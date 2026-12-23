import { randomUUID } from 'node:crypto'
import bcrypt from 'bcryptjs'
import { beforeAll, afterEach, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { prismaPlatform } from '@/lib/db/platform-prisma'
import { GET } from '@/app/api/auth/google/callback/route'
import { onboardingMe, onboardingType } from '@/features/auth/api/handlers'
import { AuthService } from '@/features/auth/services/auth-service'
import { resetPassword } from '@/features/auth/services/password-reset-service'
import { signOnboardingToken } from '@/lib/auth/onboarding'
import { assertDisposableDatabaseIdentity } from '../../../../scripts/ci/disposable-database.mjs'

const { profile } = vi.hoisted(() => ({ profile: vi.fn() }))
vi.mock('googleapis', () => ({
  google: {
    auth: { OAuth2: vi.fn(() => ({ getToken: async () => ({ tokens: {} }), setCredentials: vi.fn() })) },
    oauth2: () => ({ userinfo: { get: profile } }),
  },
}))
vi.mock('@/lib/email', () => ({ sendEmailVerificationLink: vi.fn(), sendPasswordResetEmail: vi.fn() }))

const users: string[] = []
const origin = 'http://localhost:3000'
beforeAll(async () => {
  const [identity] = await prismaPlatform.$queryRaw<Array<{
    databaseName: string; roleName: string; serverPort: number;
  }>>`SELECT current_database() AS "databaseName", current_user AS "roleName",
       inet_server_port() AS "serverPort"`
  assertDisposableDatabaseIdentity(identity, process.env)
  vi.stubEnv('NEXT_PUBLIC_APP_URL', origin)
  vi.stubEnv('GOOGLE_CLIENT_ID', 'synthetic-client')
  vi.stubEnv('GOOGLE_CLIENT_SECRET', 'synthetic-secret')
  vi.stubEnv('GOOGLE_REDIRECT_URI', origin + '/api/auth/google/callback')
})
afterEach(async () => {
  for (const email of users.splice(0)) await prismaPlatform.user.deleteMany({ where: { email } })
})

function callback(email: string, id: string) {
  profile.mockResolvedValue({ data: { email, id, verified_email: true, name: 'Test User', given_name: 'Test', family_name: 'User' } })
  return GET(new NextRequest(origin + '/api/auth/google/callback?code=synthetic&state=state', {
    headers: { cookie: 'google_oauth_state=state; google_oauth_code_verifier=' + 'v'.repeat(43) },
  }))
}

function onboardingRequest(path: string, token: string, data?: object) {
  return new NextRequest(origin + path, {
    method: data ? 'POST' : 'GET',
    headers: { cookie: 'onboarding_token=' + token, origin, 'x-request-id': randomUUID(), 'content-type': 'application/json' },
    ...(data ? { body: JSON.stringify(data) } : {}),
  })
}

it('persists a passwordless Google identity, advances onboarding, resumes and sets a local password on the same user', async () => {
  const email = 'synthetic-' + randomUUID() + '@gmail.com'
  const subject = randomUUID()
  users.push(email)
  const response = await callback(email, subject)
  expect(response.headers.get('location')).toBe(origin + '/onboarding')
  const token = response.cookies.get('onboarding_token')!.value
  const user = await prismaPlatform.user.findUniqueOrThrow({ where: { email } })
  expect(user).toMatchObject({ password: null, firstName: 'Test', lastName: 'User',
    emailVerified: true, isActive: false, onboardingStatus: 'selecting_user_type' })
  expect(await prismaPlatform.account.findMany({ where: { userId: user.id }, select: { providerId: true } })).toEqual([{ providerId: 'google' }])
  expect(await prismaPlatform.session.count({ where: { userId: user.id } })).toBe(0)
  const me = await onboardingMe(onboardingRequest('/api/auth/onboarding/me', token))
  expect(me.status).toBe(200)
  expect((await me.json()).user.userId).toBe(user.userId)
  const choose = await onboardingType(onboardingRequest('/api/auth/onboarding/type', token, { userType: 'worker' }))
  expect(choose.status).toBe(200)
  expect((await choose.json()).onboardingStatus).toBe('selecting_tenant')
  expect((await callback(email, subject)).headers.get('location')).toBe(origin + '/onboarding')
  expect(await prismaPlatform.user.count({ where: { email } })).toBe(1)

  const resetToken = signOnboardingToken({ userId: user.userId, email, purpose: 'password-reset' }, '1h')
  await prismaPlatform.user.update({ where: { userId: user.userId }, data: { resetPasswordToken: resetToken,
    resetPasswordExpiresAt: new Date(Date.now() + 3600000) } })
  const password = 'Synthetic-' + randomUUID()
  await resetPassword({ input: { token: resetToken, password } })
  const credential = await prismaPlatform.account.findUniqueOrThrow({ where: { providerId_accountId: { providerId: 'credential', accountId: user.id } } })
  expect(await bcrypt.compare(password, credential.password!)).toBe(true)
  const login = await AuthService.login({ input: { email, password } })
  expect(login.redirectTo).toBe('/onboarding')
  expect(login.user.userId).toBe(user.userId)
})

it('links verified existing credential identity without replacing its password or creating another user', async () => {
  const email = 'synthetic-' + randomUUID() + '@gmail.com'
  users.push(email)
  const password = 'Synthetic-' + randomUUID()
  const user = await prismaPlatform.user.create({ data: { email, name: 'Existing Name',
    password: await bcrypt.hash(password, 4), role: 'admin', isActive: true, emailVerified: true, onboardingStatus: null } })
  const subject = randomUUID()
  const response = await callback(email, subject)
  expect(response.headers.get('location')).toBe(origin + '/auth-callback')
  const session = await prismaPlatform.session.findUniqueOrThrow({ where: { token: response.cookies.get('auth_token')!.value } })
  expect(session.userId).toBe(user.id)
  const persisted = await prismaPlatform.user.findUniqueOrThrow({ where: { email } })
  expect(persisted.password).toBe(user.password)
  expect(persisted.name).toBe(user.name)
  expect((await AuthService.login({ input: { email, password } })).user.userId).toBe(user.userId)
  expect(await prismaPlatform.account.count({ where: { userId: user.id } })).toBe(2)
  expect(await prismaPlatform.user.count({ where: { email } })).toBe(1)
})
