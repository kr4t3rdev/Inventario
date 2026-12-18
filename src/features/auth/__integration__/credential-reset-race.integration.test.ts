import bcrypt from 'bcryptjs';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { prisma } from '@/lib/prisma';
import { prismaPlatform } from '@/lib/db/platform-prisma';
import * as betterAuthModule from '@/lib/better-auth';
import { signOnboardingToken } from '@/lib/auth/onboarding';
import { AuthService } from '@/features/auth/services/auth-service';
import { resetPassword } from '@/features/auth/services/password-reset-service';
import { authenticateUser } from '@/lib/auth-middleware';
import { NextRequest } from 'next/server';
import { ONBOARDING_SESSION_TENANT } from '@/lib/auth/session-scope';

const userId = 'credential-race-synthetic-user';
const email = 'credential-race@example.test';
const oldPassword = 'Synthetic-Password-Old-123';
const newPassword = 'Synthetic-Password-New-456';

describe('password reset and concurrent login', () => {
  let safeDatabase = false;
  beforeAll(async () => {
    const db = await prisma.$queryRaw<Array<{ name: string }>>`SELECT current_database() AS name`;
    if (!/^tcp_test_auth_race_[0-9]+$/.test(db[0]?.name ?? '')) {
      throw new Error('Unexpected database');
    }
    safeDatabase = true;
  });
  afterAll(async () => {
    vi.restoreAllMocks();
    if (safeDatabase) await prisma.user.deleteMany({ where: { userId: { in: [userId, 'pending-auth-synthetic'] } } });
  });

  it('revokes a session created by a concurrent old-password login', async () => {
    const token = signOnboardingToken({ userId, email, purpose: 'password-reset' }, '1h');
    await prisma.user.create({ data: {
      userId, email, name: 'Synthetic Test', role: 'admin', isActive: true,
      password: await bcrypt.hash(oldPassword, 4),
      resetPasswordToken: token, resetPasswordExpiresAt: new Date(Date.now() + 60_000),
    } });

    let signedIn!: () => void;
    let release!: () => void;
    const signedInPromise = new Promise<void>((resolve) => { signedIn = resolve; });
    const releasePromise = new Promise<void>((resolve) => { release = resolve; });
    const createAuth = betterAuthModule.createTransactionalAuth;
    vi.spyOn(betterAuthModule, 'createTransactionalAuth').mockImplementation((tx) => {
      const instance = createAuth(tx);
      const signIn = instance.api.signInEmail.bind(instance.api);
      vi.spyOn(instance.api, 'signInEmail').mockImplementation(async (...args) => {
        const result = await signIn(...args);
        signedIn();
        await releasePromise;
        return result;
      });
      return instance;
    });

    const login = AuthService.login({ input: { email, password: oldPassword } });
    await signedInPromise;
    const reset = resetPassword({ input: { token, password: newPassword } });
    let waiting = false;
    try {
      for (let attempt = 0; attempt < 100; attempt += 1) {
        const rows = await prisma.$queryRaw<Array<{ waiting: boolean }>>`
          SELECT EXISTS (SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND NOT granted) AS waiting
        `;
        if (rows[0]?.waiting) { waiting = true; break; }
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      expect(waiting).toBe(true);
    } finally {
      release();
    }
    const [session] = await Promise.all([login, reset]);
    await expect(prisma.session.findUnique({
      where: { token: session.tokens.accessToken },
    })).resolves.toBeNull();
    await expect(AuthService.refresh({ refreshToken: session.tokens.refreshToken })).rejects.toMatchObject({
      code: 'SESSION_EXPIRED',
    });
    await expect(AuthService.login({ input: { email, password: oldPassword } })).rejects.toMatchObject({
      code: 'INVALID_CREDENTIALS',
    });
    await expect(AuthService.login({ input: { email, password: newPassword } })).resolves.toBeDefined();
  });

  it('rolls back an uncommitted Better Auth session when the transaction expires', async () => {
    vi.restoreAllMocks();
    await prisma.session.deleteMany({ where: { userId } });
    let issuedToken = '';
    await expect(prismaPlatform.$transaction(async (tx) => {
      const instance = betterAuthModule.createTransactionalAuth(tx);
      const issued = await instance.api.signInEmail({ body: { email, password: newPassword } });
      issuedToken = issued.token;
      await new Promise((resolve) => setTimeout(resolve, 3000));
    }, { timeout: 2000 })).rejects.toThrow();
    expect(issuedToken).not.toBe('');
    await expect(prisma.session.findUnique({ where: { token: issuedToken } })).resolves.toBeNull();
  });

  it('keeps onboarding sessions restricted after activation and rejects tenant overrides', async () => {
    vi.restoreAllMocks();
    const pendingEmail = 'pending-auth-synthetic@example.test';
    await prisma.user.create({ data: {
      userId: 'pending-auth-synthetic', email: pendingEmail, name: 'Pending User',
      role: 'regularUser', isActive: false, onboardingStatus: 'selecting_user_type',
      password: await bcrypt.hash(oldPassword, 4),
    } });
    const login = await AuthService.login({ input: { email: pendingEmail, password: oldPassword } });
    expect(login.redirectTo).toBe('/onboarding');
    expect(login.onboardingToken).toBeTruthy();
    await expect(prisma.session.findUnique({ where: { token: login.tokens.accessToken } }))
      .resolves.toMatchObject({ activeTenantId: ONBOARDING_SESSION_TENANT });
    await prisma.user.update({ where: { userId: 'pending-auth-synthetic' }, data: { isActive: true, onboardingStatus: null } });
    const response = await authenticateUser(new NextRequest('http://localhost/api/test', {
      headers: { authorization: `Bearer ${login.tokens.accessToken}`, 'x-tenant-id': 'other-tenant' },
    }));
    expect(response).toBeInstanceOf(Response);
    expect((response as Response).status).toBe(401);
    await expect(AuthService.refresh({ refreshToken: login.tokens.refreshToken, client: { tenantId: 'other-tenant' } }))
      .rejects.toMatchObject({ code: 'SESSION_EXPIRED' });
  });

});
