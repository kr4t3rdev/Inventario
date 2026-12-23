import { NextRequest, NextResponse } from 'next/server'
import { randomBytes, randomUUID } from 'node:crypto'
import { google } from 'googleapis'
import { prismaPlatform as prisma } from '@/lib/db/platform-prisma'
import { resolveTenantContext } from '@/lib/auth-middleware'
import { createMobileSessionBridge } from '@/features/auth/services/mobile-session-bridge'
import { withCredentialLock } from '@/features/auth/services/credential-lock'
import { REFRESH_TTL_SECONDS } from '@/lib/auth/session-scope';
import {
  ONBOARDING_TOKEN_COOKIE,
  ONBOARDING_TOKEN_COOKIE_PATH,
  ONBOARDING_TOKEN_MAX_AGE_SECONDS,
  isOnboardingFlowOpen as isMidOAuthOnboarding,
} from '@/features/auth/services/onboarding-session'
import { signOnboardingToken } from '@/lib/auth/onboarding'
import {
  GOOGLE_OAUTH_CALLBACK_PATH,
  GOOGLE_OAUTH_CODE_VERIFIER_COOKIE,
  GOOGLE_OAUTH_STATE_COOKIE,
  matchesGoogleOAuthState,
} from '@/features/auth/services/google-oauth-state'

export const dynamic = 'force-dynamic'

/**
 * @description Redirige a una ruta local y elimina el state OAuth de un solo uso.
 * @param {NextRequest} request - Request que contiene el host de retorno.
 * @param {string} path - Ruta local fija de destino.
 * @param {string} [error] - Código público de error opcional.
 * @param {Record<string, string>} [query] - Parámetros fijos para el destino local.
 * @returns {NextResponse} Redirección con la cookie OAuth invalidada.
 */
function redirectAfterOAuth(
  request: NextRequest,
  path: string,
  error?: string,
  query: Record<string, string> = {},
): NextResponse {
  let destination = new URL(path, request.url)

  try {
    const configuredAppUrl = process.env.NEXT_PUBLIC_APP_URL
    if (configuredAppUrl) {
      const configuredOrigin = new URL(configuredAppUrl)
      if (process.env.NODE_ENV === 'production' && configuredOrigin.protocol !== 'https:') {
        throw new Error('NEXT_PUBLIC_APP_URL must use HTTPS in production')
      }
      destination = new URL(path, configuredOrigin.origin)
    } else if (process.env.NODE_ENV === 'production') {
      throw new Error('NEXT_PUBLIC_APP_URL is required in production')
    }
  } catch (cause) {
    console.error('[google-oauth] Invalid redirect origin', cause)
    const response = NextResponse.json({ error: 'OAuth no disponible' }, { status: 500 })
    clearOAuthStateCookie(response)
    return response
  }

  if (error) destination.searchParams.set('error', error)
  for (const [key, value] of Object.entries(query)) destination.searchParams.set(key, value)

  const response = NextResponse.redirect(destination)
  clearOAuthStateCookie(response)
  return response
}

/**
 * @description Elimina la cookie temporal que liga el callback a su solicitud OAuth.
 * @param {NextResponse} response - Respuesta que recibirá el navegador.
 * @returns {void} No retorna valor.
 */
function clearOAuthStateCookie(response: NextResponse): void {
  const cookieOptions = {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax' as const,
    path: GOOGLE_OAUTH_CALLBACK_PATH,
    maxAge: 0,
  }
  response.cookies.set(GOOGLE_OAUTH_STATE_COOKIE, '', cookieOptions)
  response.cookies.set(GOOGLE_OAUTH_CODE_VERIFIER_COOKIE, '', cookieOptions)
}

function onboardingResponse(request: NextRequest, user: { userId: string; email: string }) {
  const response = redirectAfterOAuth(request, '/onboarding')
  if (response.status !== 307) return response
  response.cookies.set(ONBOARDING_TOKEN_COOKIE, signOnboardingToken(
    { userId: user.userId, email: user.email, purpose: 'onboarding' }, '48h',
  ), {
    httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax',
    path: ONBOARDING_TOKEN_COOKIE_PATH, maxAge: ONBOARDING_TOKEN_MAX_AGE_SECONDS,
  })
  response.cookies.set('auth_token', '', { path: '/', maxAge: 0 })
  response.cookies.set('refreshToken', '', { path: '/', maxAge: 0 })
  return response
}

/**
 * @description Callback de Google OAuth: inicia sesión o dirige al registro si no existe el usuario.
 * @param {NextRequest} request - Request de Next.js
 * @returns {NextResponse} Redirección a auth-callback o error
 */
export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url)
    const code = searchParams.get('code')
    const error = searchParams.get('error')
    const expectedState = request.cookies.get(GOOGLE_OAUTH_STATE_COOKIE)?.value
    const codeVerifier = request.cookies.get(GOOGLE_OAUTH_CODE_VERIFIER_COOKIE)?.value
    if (
      !matchesGoogleOAuthState(expectedState, searchParams.get('state')) ||
      !codeVerifier
    ) {
      return redirectAfterOAuth(request, '/login', 'oauth_state_invalid')
    }

    // El callback de error de Google también debe probar el state de la solicitud original.
    if (error) return redirectAfterOAuth(request, '/login', 'google_auth_failed')
    if (!code) return redirectAfterOAuth(request, '/login', 'missing_code')

    const clientId = process.env.GOOGLE_CLIENT_ID
    const clientSecret = process.env.GOOGLE_CLIENT_SECRET
    const redirectUri = process.env.GOOGLE_REDIRECT_URI
    if (!clientId || !clientSecret || !redirectUri) {
      return redirectAfterOAuth(request, '/login', 'google_oauth_unavailable')
    }

    const oauth2Client = new google.auth.OAuth2(clientId, clientSecret, redirectUri)

    // Intercambiamos el code por tokens
    const { tokens } = await oauth2Client.getToken({ code, codeVerifier })
    oauth2Client.setCredentials(tokens)

    // Obtenemos info del usuario
    const oauth2 = google.oauth2({
      auth: oauth2Client,
      version: 'v2',
    })

    const userInfo = await oauth2.userinfo.get()
    const { id: googleId, name, given_name: givenName, family_name: familyName, verified_email: verifiedEmail } = userInfo.data
    const email = userInfo.data.email?.trim().toLowerCase()

    if (!email) return redirectAfterOAuth(request, '/login', 'no_email')
    if (!googleId) return redirectAfterOAuth(request, '/login', 'google_account_mismatch')
    if (verifiedEmail !== true) {
      return redirectAfterOAuth(request, '/login', 'google_email_not_verified')
    }

    // Google solo es autoridad del correo actual para Gmail y su propio Workspace.
    const hostedDomain = userInfo.data.hd?.trim().toLowerCase()
    const authoritativeEmail = email.endsWith('@gmail.com') ||
      Boolean(hostedDomain && email.endsWith('@' + hostedDomain))
    const select = {
      userId: true, email: true, name: true, googleId: true, isActive: true,
      expiresAt: true, onboardingStatus: true, emailVerifiedAt: true, role: true,
    } as const
    const providerAccount = await prisma.account.findUnique({
      where: { providerId_accountId: { providerId: 'google', accountId: googleId } },
      select: { userId: true },
    })
    const linkedUser = await prisma.user.findUnique({
      where: providerAccount ? { id: providerAccount.userId } : { googleId },
      select,
    })
    const matches = linkedUser ? [linkedUser] : await prisma.user.findMany({
      where: { email: { equals: email, mode: 'insensitive' } }, select, take: 2,
    })
    if (matches.length > 1 || (providerAccount && !linkedUser)) {
      return redirectAfterOAuth(request, '/login', 'google_account_mismatch')
    }
    const initialUser = matches[0]

    if (!initialUser) {
      if (!authoritativeEmail) return redirectAfterOAuth(request, '/login', 'google_link_verification_required')
      const firstName = givenName?.trim() || null
      const lastName = familyName?.trim() || null
      const fullName = name?.trim() || [firstName, lastName].filter(Boolean).join(' ')
      if (!fullName) return redirectAfterOAuth(request, '/login', 'google_profile_incomplete')
      const created = await prisma.$transaction(async (tx) => {
        const user = await tx.user.create({
          data: {
            email, name: fullName, firstName, lastName, password: null, googleId,
            role: 'regularUser', isActive: false, emailVerified: true,
            emailVerifiedAt: new Date(), onboardingStatus: 'selecting_user_type',
          },
        })
        await tx.account.create({
          data: { id: randomUUID(), providerId: 'google', accountId: googleId, userId: user.id },
        })
        return user
      })
      return onboardingResponse(request, created)
    }

    return await withCredentialLock(initialUser.userId, async (tx) => {
    const user = await tx.user.findUnique({ where: { userId: initialUser.userId }, select })
    if (!user) return redirectAfterOAuth(request, '/login', 'user_inactive')

    let isMidOnboarding = user.role !== 'admin' && isMidOAuthOnboarding(user.onboardingStatus)
    if (isMidOnboarding && await tx.tenantMembership.findFirst({
      where: { userId: user.userId, isActive: true }, select: { membershipId: true },
    })) {
      isMidOnboarding = false
    }
    if (!isMidOnboarding && user.isActive === false) {
      return redirectAfterOAuth(request, '/login', 'user_inactive')
    }
    if (
      !isMidOnboarding &&
      user.expiresAt &&
      new Date(user.expiresAt) <= new Date() &&
      user.role !== 'admin'
    ) {
      return redirectAfterOAuth(request, '/login', 'license_expired')
    }

    const alreadyLinked = user.googleId === googleId || providerAccount?.userId === user.userId
    if ((user.googleId && user.googleId !== googleId) ||
        (providerAccount && providerAccount.userId !== user.userId)) {
      return redirectAfterOAuth(request, '/login', 'google_account_mismatch')
    }
    if (!alreadyLinked && (!authoritativeEmail || !user.emailVerifiedAt ||
        user.email.trim().toLowerCase() !== email)) {
      return redirectAfterOAuth(request, '/login', 'google_link_verification_required')
    }
    // Registrar el proveedor en Better Auth sin actualizar ni crear credenciales.
    const account = await tx.account.upsert({
      where: { providerId_accountId: { providerId: 'google', accountId: googleId } },
      create: { id: randomUUID(), providerId: 'google', accountId: googleId, userId: user.userId },
      update: {},
      select: { userId: true },
    })
    if (account.userId !== user.userId) throw new Error('Google account ownership mismatch')
    if (!user.googleId) {
      await tx.user.update({ where: { userId: user.userId }, data: { googleId } })
    }

    if (!isMidOnboarding && isMidOAuthOnboarding(user.onboardingStatus)) {
      await tx.user.update({ where: { userId: user.userId }, data: { onboardingStatus: null } })
    }

    // Google ya verificó el correo: habilitar continuación de onboarding sin una sesión app.
    if (isMidOnboarding) {
      if (user.onboardingStatus === 'pending_email_verification') {
        await tx.user.update({
          where: { userId: user.userId },
          data: {
            ...(user.emailVerifiedAt ? {} : { emailVerifiedAt: new Date() }),
            onboardingStatus: 'selecting_user_type',
          },
        })
      }

      return onboardingResponse(request, user)
    }

    // Resolvemos el contexto del tenant (igual que en login normal).
    let tenantContext: Awaited<ReturnType<typeof resolveTenantContext>> = null
    if (!isMidOnboarding && user.role !== 'admin' && user.role !== 'salesAgent') {
      tenantContext = await resolveTenantContext(user.userId, null)
      if (!tenantContext) return redirectAfterOAuth(request, '/login', 'no_tenant')
    }

    const token = randomBytes(32).toString('base64url')
    const expiresAt = new Date(Date.now() + REFRESH_TTL_SECONDS * 1000)
    await tx.session.create({
      data: {
        id: randomUUID(),
        userId: user.userId,
        token,
        expiresAt,
        ipAddress: request.headers.get('x-forwarded-for'),
        userAgent: request.headers.get('user-agent'),
      },
    })

    let tokenPair
    try {
      const transactionBridge = createMobileSessionBridge({
        findUnique: (args) => tx.session.findUnique(args),
        updateMany: (args) => tx.session.updateMany(args),
      })
      tokenPair = await transactionBridge.issue(token, tenantContext?.tenantId ?? null)

      const ipAddress = request.headers.get('x-forwarded-for') || null
      const userAgent = request.headers.get('user-agent') || null
      await tx.userActivityLog.create({
        data: {
          userId: user.userId,
          action: 'google_login',
          details: JSON.stringify({ timestamp: new Date().toISOString(), googleId: userInfo.data.id }),
          ipAddress,
          userAgent,
          performedBy: user.userId,
        },
      })
    } catch (error) {
      await tx.session.deleteMany({ where: { token } })
      throw error
    }
    const accessToken = tokenPair.accessToken.token
    const refreshToken = tokenPair.refreshToken.token

    // La sesión se entrega solo en cookies httpOnly; los tokens no aparecen en la URL.
    const response = redirectAfterOAuth(
      request,
      '/auth-callback',
      undefined,
      isMidOnboarding ? { isNewUser: 'true' } : {},
    )
    response.cookies.set('auth_token', accessToken, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      path: '/',
      maxAge: tokenPair.accessToken.expiresInSeconds,
    })

    response.cookies.set('refreshToken', refreshToken, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      path: '/',
      maxAge: tokenPair.refreshToken.expiresInSeconds,
    })

    return response
    })
   } catch (error) {
     console.error(
       '[google-oauth] Callback failed',
       error instanceof Error ? error.name : 'UnknownError',
     )
     return redirectAfterOAuth(request, '/login', 'callback_error')
   }
}
