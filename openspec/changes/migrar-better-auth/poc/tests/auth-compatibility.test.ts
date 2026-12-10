import bcrypt from 'bcryptjs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { auth, prisma, resetTokensForTest } from '../auth.config.js';
import { mapLegacyUserIdentity } from '../legacy-user-mapping.js';
import { resolveSessionTenant } from '../tenant-compatibility.js';
import { createMobileSessionBridge } from '../mobile-session-bridge.js';

const DB_NAME = 'tcp_better_auth_test_1794607235';
const PASSWORD = 'Synthetic-PoC-password-42';
const tenantA = 'poc-tenant-a';
const tenantB = 'poc-tenant-b';

async function makeLegacyUser(
  id: string,
  email: string,
  emailVerifiedAt: Date | null = new Date(),
) {
  const hash = await bcrypt.hash(PASSWORD, 4);
  const identity = mapLegacyUserIdentity({ userId: id, emailVerifiedAt });
  const user = await prisma.user.create({
    data: {
      id: identity.id,
      name: `Synthetic ${id}`,
      email,
      password: hash,
      emailVerified: identity.emailVerified,
      emailVerifiedAt,
      onboardingStatus: null,
      memberships: {
        create: [
          { membershipId: `${id}-membership-a`, tenantId: tenantA, tenantRole: 'admin' },
          { membershipId: `${id}-membership-b`, tenantId: tenantB, tenantRole: 'viewer' },
        ],
      },
    },
  });
  await prisma.account.create({
    data: {
      id: `${id}-credential`,
      accountId: id,
      providerId: 'credential',
      userId: id,
      password: hash,
    },
  });
  return user;
}

async function post(path: string, body: unknown, headers: HeadersInit = {}) {
  return auth.handler(new Request(`http://localhost:4100/api/auth${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  }));
}

describe('Better Auth compatibility PoC over the generated Prisma schema', () => {
  beforeAll(async () => {
    const rows = await prisma.$queryRaw<Array<{ name: string }>>`SELECT current_database() AS name`;
    if (rows[0]?.name !== DB_NAME) {
      throw new Error(`Refusing PoC writes to unexpected database: ${rows[0]?.name}`);
    }
  });

  afterAll(async () => {
    await prisma.user.deleteMany({ where: { id: { startsWith: 'poc-user-' } } });
    await prisma.$disconnect();
  });

  it('maps legacy verification timestamps and identity to Better Auth fields', () => {
    const userId = 'legacy-user-id';

    expect(mapLegacyUserIdentity({ userId, emailVerifiedAt: new Date() })).toEqual({
      id: userId,
      emailVerified: true,
    });
    expect(mapLegacyUserIdentity({ userId, emailVerifiedAt: null })).toEqual({
      id: userId,
      emailVerified: false,
    });
  });

  it('maps Better Auth user.id to the existing User.userId without changing identity', async () => {
    const id = 'poc-user-identity';
    await makeLegacyUser(id, `${id}@example.test`);

    const response = await post('/sign-in/email', {
      email: `${id}@example.test`,
      password: PASSWORD,
    });
    const body = await response.json() as { token?: string; user?: { id?: string } };

    expect(response.status).toBe(200);
    expect(body.user?.id).toBe(id);
    expect(body.token).toBeTruthy();
    const session = await prisma.session.findFirst({ where: { token: body.token } });
    expect(session?.userId).toBe(id);
    expect((await prisma.user.findUnique({ where: { id } }))?.id).toBe(id);
  });

  it('verifies a legacy bcrypt hash and accepts Bearer authorization for session lookup', async () => {
    const id = 'poc-user-bcrypt';
    const legacyUser = await makeLegacyUser(id, `${id}@example.test`);
    const legacyPasswordHash = legacyUser.password;
    expect(legacyPasswordHash).not.toBeNull();
    if (!legacyPasswordHash) throw new Error('Synthetic fixture is missing its bcrypt hash');
    expect(await bcrypt.compare(PASSWORD, legacyPasswordHash)).toBe(true);

    const signIn = await post('/sign-in/email', {
      email: `${id}@example.test`,
      password: PASSWORD,
    });
    const { token } = await signIn.json() as { token: string };
    const sessionResponse = await auth.handler(new Request(
      'http://localhost:4100/api/auth/get-session',
      { headers: { authorization: `Bearer ${token}` } },
    ));
    const sessionBody = await sessionResponse.json() as {
      user?: { id?: string };
      session?: { userId?: string };
    };

    expect(signIn.status).toBe(200);
    expect(sessionResponse.status).toBe(200);
    expect(sessionBody.user?.id).toBe(id);
    expect(sessionBody.session?.userId).toBe(id);
  });

  it('rejects an incorrect password without creating a session', async () => {
    const id = 'poc-user-wrong-password';
    await makeLegacyUser(id, `${id}@example.test`);

    const response = await post('/sign-in/email', {
      email: `${id}@example.test`,
      password: 'Wrong-synthetic-password-99',
    });

    expect(response.status).toBe(401);
    expect(await prisma.session.count({ where: { userId: id } })).toBe(0);
  });

  it('resets a legacy bcrypt credential and revokes pre-reset sessions', async () => {
    const id = 'poc-user-password-reset';
    await makeLegacyUser(id, `${id}@example.test`);
    const oldLogin = await post('/sign-in/email', {
      email: `${id}@example.test`,
      password: PASSWORD,
    });
    const { token: oldSessionToken } = await oldLogin.json() as { token: string };
    resetTokensForTest.length = 0;

    const requestReset = await post('/request-password-reset', {
      email: `${id}@example.test`,
    });
    const resetToken = resetTokensForTest[0];
    expect(resetToken).toBeTruthy();
    if (!resetToken) throw new Error('Reset callback did not capture a token');
    const reset = await post('/reset-password', {
      token: resetToken,
      newPassword: 'Synthetic-New-password-47',
    });
    const oldSession = await auth.handler(new Request(
      'http://localhost:4100/api/auth/get-session',
      { headers: { authorization: `Bearer ${oldSessionToken}` } },
    ));
    const oldPasswordLogin = await post('/sign-in/email', {
      email: `${id}@example.test`,
      password: PASSWORD,
    });
    const newPasswordLogin = await post('/sign-in/email', {
      email: `${id}@example.test`,
      password: 'Synthetic-New-password-47',
    });

    expect(requestReset.status).toBe(200);
    expect(reset.status).toBe(200);
    expect(await oldSession.json()).toBeNull();
    expect(oldPasswordLogin.status).toBe(401);
    expect(newPasswordLogin.status).toBe(200);
  });

  it('blocks a legacy account whose email verification timestamp is absent', async () => {
    const id = 'poc-user-unverified';
    await makeLegacyUser(id, `${id}@example.test`, null);

    const response = await post('/sign-in/email', {
      email: `${id}@example.test`,
      password: PASSWORD,
    });

    expect(response.status).toBe(403);
    expect(await prisma.session.count({ where: { userId: id } })).toBe(0);
  });

  it('keeps a session scoped to its identity while tenant membership remains separate', async () => {
    const id = 'poc-user-tenants';
    await makeLegacyUser(id, `${id}@example.test`);

    const signIn = await post('/sign-in/email', {
      email: `${id}@example.test`,
      password: PASSWORD,
    });
    const { token } = await signIn.json() as { token: string };
    const session = await prisma.session.findUnique({ where: { token } });
    const memberships = await prisma.tenantMembership.findMany({
      where: { userId: session?.userId, isActive: true },
      orderBy: { tenantId: 'asc' },
    });

    expect(session?.userId).toBe(id);
    expect(memberships.map(({ tenantId }) => tenantId).sort()).toEqual([tenantA, tenantB]);
    expect(memberships.every(({ userId }) => userId === id)).toBe(true);
  });

  it('rejects an expired session when the token is presented as Bearer', async () => {
    const id = 'poc-user-expired';
    await makeLegacyUser(id, `${id}@example.test`);
    const signIn = await post('/sign-in/email', {
      email: `${id}@example.test`,
      password: PASSWORD,
    });
    const { token } = await signIn.json() as { token: string };
    await prisma.session.update({
      where: { token },
      data: { expiresAt: new Date(Date.now() - 60_000) },
    });
    const response = await auth.handler(new Request(
      'http://localhost:4100/api/auth/get-session',
      { headers: { authorization: `Bearer ${token}` } },
    ));

    expect(await response.json()).toBeNull();
  });

  it('resolves x-tenant-id only through the authenticated user active membership', async () => {
    const id = 'poc-user-tenant-resolver';
    await makeLegacyUser(id, `${id}@example.test`);
    const signIn = await post('/sign-in/email', {
      email: `${id}@example.test`,
      password: PASSWORD,
    });
    const { token } = await signIn.json() as { token: string };
    await prisma.tenantMembership.update({
      where: { tenantId_userId: { tenantId: tenantB, userId: id } },
      data: { isActive: false },
    });

    await expect(resolveSessionTenant(prisma, token, tenantA)).resolves.toEqual({
      tenantId: tenantA,
      tenantRole: 'admin',
    });
    await expect(resolveSessionTenant(prisma, token, tenantB)).resolves.toBeNull();
    await expect(resolveSessionTenant(prisma, token, 'poc-tenant-not-owned')).resolves.toBeNull();
  });

  it('does not resolve tenant context from x-tenant-id by itself', async () => {
    const id = 'poc-user-tenant-header';
    await makeLegacyUser(id, `${id}@example.test`);
    const signIn = await post('/sign-in/email', {
      email: `${id}@example.test`,
      password: PASSWORD,
    });
    const { token } = await signIn.json() as { token: string };
    const response = await auth.handler(new Request(
      'http://localhost:4100/api/auth/get-session',
      { headers: {
        authorization: `Bearer ${token}`,
        'x-tenant-id': tenantA,
      } },
    ));
    const body = await response.json() as {
      user?: Record<string, unknown>;
      session?: Record<string, unknown>;
    };

    expect(body.user?.tenantId).toBeUndefined();
    expect(body.session?.tenantId).toBeUndefined();
  });

  it('revokes a Bearer session on sign-out so the same token no longer authenticates', async () => {
    const id = 'poc-user-logout';
    await makeLegacyUser(id, `${id}@example.test`);
    const signIn = await post('/sign-in/email', {
      email: `${id}@example.test`,
      password: PASSWORD,
    });
    const { token } = await signIn.json() as { token: string };
    const bridge = createMobileSessionBridge(prisma);
    const mobileTokens = await bridge.issue(token);
    const signOut = await post('/sign-out', {}, { authorization: `Bearer ${token}` });
    const sessionResponse = await auth.handler(new Request(
      'http://localhost:4100/api/auth/get-session',
      { headers: { authorization: `Bearer ${token}` } },
    ));

    expect(signOut.status).toBe(200);
    expect(await prisma.session.findUnique({ where: { token } })).toBeNull();
    expect(await sessionResponse.json()).toBeNull();
    await expect(bridge.refresh(mobileTokens.refreshToken.token)).rejects.toThrow(
      'El token de actualización no es válido',
    );
  });

  it('revokes every session when the current session requests revoke-sessions', async () => {
    const id = 'poc-user-revoke-all';
    await makeLegacyUser(id, `${id}@example.test`);
    const firstLogin = await post('/sign-in/email', {
      email: `${id}@example.test`,
      password: PASSWORD,
    });
    const secondLogin = await post('/sign-in/email', {
      email: `${id}@example.test`,
      password: PASSWORD,
    });
    const { token: firstToken } = await firstLogin.json() as { token: string };
    const { token: secondToken } = await secondLogin.json() as { token: string };
    const revoked = await post('/revoke-sessions', {}, {
      authorization: `Bearer ${firstToken}`,
    });
    const firstSession = await auth.handler(new Request(
      'http://localhost:4100/api/auth/get-session',
      { headers: { authorization: `Bearer ${firstToken}` } },
    ));
    const secondSession = await auth.handler(new Request(
      'http://localhost:4100/api/auth/get-session',
      { headers: { authorization: `Bearer ${secondToken}` } },
    ));

    expect(revoked.status).toBe(200);
    expect(await firstSession.json()).toBeNull();
    expect(await secondSession.json()).toBeNull();
  });

  it('rotates a mobile token pair through the same Better Auth session authority', async () => {
    const id = 'poc-user-mobile-rotation';
    await makeLegacyUser(id, `${id}@example.test`);
    const signIn = await post('/sign-in/email', {
      email: `${id}@example.test`,
      password: PASSWORD,
    });
    const { token } = await signIn.json() as { token: string };
    const bridge = createMobileSessionBridge(prisma);
    const initialPair = await bridge.issue(token);
    const refreshResult = await bridge.refresh(initialPair.refreshToken.token);
    const oldAccessSession = await auth.handler(new Request(
      'http://localhost:4100/api/auth/get-session',
      { headers: { authorization: `Bearer ${initialPair.accessToken.token}` } },
    ));
    const newAccessSession = await auth.handler(new Request(
      'http://localhost:4100/api/auth/get-session',
      { headers: { authorization: `Bearer ${refreshResult.accessToken.token}` } },
    ));

    expect(refreshResult.accessToken.token).not.toBe(initialPair.accessToken.token);
    expect(refreshResult.refreshToken.token).not.toBe(initialPair.refreshToken.token);
    expect(await oldAccessSession.json()).toBeNull();
    expect((await newAccessSession.json() as { user?: { id?: string } }).user?.id).toBe(id);
  });

  it('allows only one concurrent refresh and rejects replay of the old refresh token', async () => {
    const id = 'poc-user-mobile-replay';
    await makeLegacyUser(id, `${id}@example.test`);
    const signIn = await post('/sign-in/email', {
      email: `${id}@example.test`,
      password: PASSWORD,
    });
    const { token } = await signIn.json() as { token: string };
    const bridge = createMobileSessionBridge(prisma);
    const initialPair = await bridge.issue(token);
    const attempts = await Promise.allSettled([
      bridge.refresh(initialPair.refreshToken.token),
      bridge.refresh(initialPair.refreshToken.token),
    ]);

    expect(attempts.filter(({ status }) => status === 'fulfilled')).toHaveLength(1);
    expect(attempts.filter(({ status }) => status === 'rejected')).toHaveLength(1);
  });

  it('does not pretend Better Auth implements the legacy refresh-token pair contract', async () => {
    const id = 'poc-user-mobile';
    await makeLegacyUser(id, `${id}@example.test`);
    const signIn = await post('/sign-in/email', {
      email: `${id}@example.test`,
      password: PASSWORD,
    });
    const body = await signIn.json() as Record<string, unknown>;

    expect(signIn.status).toBe(200);
    expect(body.token).toBeTruthy();
    expect(body.refreshToken).toBeUndefined();
  });
});
