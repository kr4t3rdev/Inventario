import bcrypt from 'bcryptjs';
import { assertDisposableDatabaseIdentity } from '../../../../scripts/ci/disposable-database.mjs';
import { NextRequest } from 'next/server';
import { AuthService } from '@/features/auth/services/auth-service';
import { authenticateUser, resolveTenantContext } from '@/lib/auth-middleware';
import { proxy } from '@/proxy';
import { POST as webLogout } from '@/app/api/auth/logout/route';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { GET as getMobileMe } from '@/app/api/mobile/v1/auth/me/route';
import { POST as postMobileLogin } from '@/app/api/mobile/v1/auth/login/route';
import { POST as postMobileLogout } from '@/app/api/mobile/v1/auth/logout/route';
import { POST as postMobileRefresh } from '@/app/api/mobile/v1/auth/refresh/route';
import { GET as getMobileTenants } from '@/app/api/mobile/v1/auth/tenants/route';
import { prisma } from '@/lib/prisma';
import { AuthSessionFromJSON } from '../../../../sdks/mobile-v1/typescript/src/models/AuthSession';
import { TokenPairFromJSON } from '../../../../sdks/mobile-v1/typescript/src/models/TokenPair';
import { revokeAdminUserSessions } from '@/features/admin/server/admin-global-queries';

const TEST_USER_ID = 'mobile-v1-integration-user';
const TEST_EMAIL = 'mobile-v1-integration@example.test';
const TEST_PASSWORD = 'Synthetic-Mobile-V1-password-45';

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

interface MobileAuthSession {
  accessToken: { token: string; expiresInSeconds: number };
  refreshToken: { token: string; expiresInSeconds: number };
  user: {
    userId: string;
    email: string;
    role?: string;
    name?: string;
    tenantId?: string;
    tenantRole?: string;
  };
}

interface MobileTokenPair {
  accessToken: { token: string; expiresInSeconds: number };
  refreshToken: { token: string; expiresInSeconds: number };
}

/**
 * @description Crea una solicitud JSON local para las rutas Mobile v1.
 * @param {string} path - Ruta relativa del endpoint.
 * @param {unknown} body - Cuerpo JSON de la solicitud.
 * @param {string | null} bearerToken - Token Bearer opcional.
 * @returns {Request} Solicitud HTTP sintética.
 */
function jsonRequest(
  path: string,
  body: unknown,
  bearerToken?: string | null,
): Request {
  return new Request(`http://localhost:3000${path}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(bearerToken ? { authorization: `Bearer ${bearerToken}` } : {}),
    },
    body: JSON.stringify(body),
  });
}

/**
 * @description Crea una solicitud GET local con autenticación Bearer opcional.
 * @param {string} path - Ruta relativa del endpoint.
 * @param {string | null} bearerToken - Token Bearer opcional.
 * @returns {Request} Solicitud HTTP sintética.
 */
function getRequest(
  path: string,
  bearerToken?: string | null,
  tenantId?: string,
): Request {
  return new Request(`http://localhost:3000${path}`, {
    method: 'GET',
    headers: {
      ...(bearerToken ? { authorization: `Bearer ${bearerToken}` } : {}),
      ...(tenantId ? { 'x-tenant-id': tenantId } : {}),
    },
  });
}

/**
 * @description Lee y valida el cuerpo JSON de una respuesta Mobile v1.
 * @param {Response} response - Respuesta HTTP.
 * @returns {Promise<Record<string, unknown>>} Cuerpo JSON.
 */
async function readJson(response: Response): Promise<Record<string, unknown>> {
  return response.json() as Promise<Record<string, unknown>>;
}

/**
 * @description Ejecuta el login Mobile v1 y lo decodifica con el SDK generado.
 * @returns {Promise<MobileAuthSession>} Sesión móvil decodificada.
 */
async function loginThroughSdk(): Promise<MobileAuthSession> {
  const response = await postMobileLogin(jsonRequest('/api/mobile/v1/auth/login', {
    email: TEST_EMAIL,
    password: TEST_PASSWORD,
  }));

  expect(response.status).toBe(200);
  const body = await readJson(response);
  const session = AuthSessionFromJSON(body);

  expect(session.user.userId).toBe(TEST_USER_ID);
  expect(session.user.email).toBe(TEST_EMAIL);
  expect(session.accessToken.token).toBeTruthy();
  expect(session.refreshToken.token).toBeTruthy();
  return session as MobileAuthSession;
}

/**
 * @description Verifica el ciclo Mobile v1 completo sobre PostgreSQL desechable.
 * @returns {Promise<void>} Completa al probar rotación, replay y logout aislado.
 */
describe('Mobile v1 Better Auth session lifecycle', () => {
  let safeDatabase = false;
  beforeAll(async () => {
    const rows = await prisma.$queryRaw<
      Array<{ name: string; owner: string; port: number }>
    >`
      SELECT current_database() AS name, current_user AS owner, inet_server_port() AS port
    `;
    const database = rows[0];
    if (!database) {
      throw new Error('Refusing Mobile v1 integration writes outside its disposable database');
    }
    assertDisposableDatabaseIdentity({
      databaseName: database.name, roleName: database.owner, serverPort: database.port,
    }, process.env);
    safeDatabase = true;

    await prisma.user.deleteMany({ where: { userId: TEST_USER_ID } });
    const passwordHash = await bcrypt.hash(TEST_PASSWORD, 4);
    await prisma.user.create({
      data: {
        userId: TEST_USER_ID,
        name: 'Synthetic Mobile v1 Admin',
        email: TEST_EMAIL,
        password: passwordHash,
        role: 'admin',
        isActive: true,
        onboardingStatus: null,
        emailVerifiedAt: new Date(),
        emailVerified: true,
      },
    });
  });

  afterAll(async () => {
    if (safeDatabase) await prisma.user.deleteMany({ where: { userId: TEST_USER_ID } });
  });

  it('rejects future licenses and selects only the currently effective license', async () => {
    const tenant = await prisma.tenant.create({ data: { nombre: 'R13 license', slug: 'r13-license' } });
    try {
      await prisma.tenantMembership.create({ data: {
        tenantId: tenant.tenantId, userId: TEST_USER_ID, tenantRole: 'manager', isActive: true,
      } });
      const now = Date.now();
      await prisma.tenantLicense.create({ data: {
        tenantId: tenant.tenantId, inicio: new Date(now + 60_000), expiracion: new Date(now + 120_000),
        maxProductos: 999,
      } });
      expect(await resolveTenantContext(TEST_USER_ID, tenant.tenantId)).toBeNull();
      expect(await resolveTenantContext(TEST_USER_ID, null)).toBeNull();
      const current = await prisma.tenantLicense.create({ data: {
        tenantId: tenant.tenantId, inicio: new Date(), expiracion: new Date(now + 60_000),
        maxProductos: 123,
      } });
      expect((await resolveTenantContext(TEST_USER_ID, tenant.tenantId))?.planLimits?.maxProductos).toBe(123);
      await prisma.tenantLicense.update({
        where: { tenantLicenseId: current.tenantLicenseId }, data: { expiracion: new Date() },
      });
      expect(await resolveTenantContext(TEST_USER_ID, tenant.tenantId)).toBeNull();
    } finally {
      await prisma.tenant.delete({ where: { tenantId: tenant.tenantId } });
    }
  });

  it('revokes the authenticated session after concurrent token rotation, not another login', async () => {
    const first = await loginThroughSdk();
    const other = await loginThroughSdk();
    const verified = await authenticateUser(new NextRequest('http://localhost:3000/api/auth/logout', {
      headers: { authorization: `Bearer ${first.accessToken.token}` },
    }));
    if ('status' in verified) throw new Error('Expected verified session');
    expect(verified.user).not.toHaveProperty('sessionId');
    const rotated = await AuthService.refresh({ refreshToken: first.refreshToken.token });
    await AuthService.logout({ user: verified.user, sessionToken: first.accessToken.token });
    expect(await prisma.session.findUnique({ where: { token: rotated.accessToken } })).toBeNull();
    expect(await prisma.session.findUnique({ where: { token: other.accessToken.token } })).not.toBeNull();
  });

  it('renews an active admin even when the account expiry is in the past', async () => {
    await prisma.user.update({ where: { userId: TEST_USER_ID }, data: { expiresAt: new Date(0) } });
    try {
      const session = await loginThroughSdk();
      const response = await postMobileRefresh(jsonRequest('/api/mobile/v1/auth/refresh', {
        refreshToken: session.refreshToken.token,
      }));
      expect(response.status).toBe(200);
    } finally {
      await prisma.user.update({ where: { userId: TEST_USER_ID }, data: { expiresAt: null } });
    }
  });

  it('recovers web cookies after access expires and revokes refresh on a late logout', async () => {
    const session = await loginThroughSdk();
    await prisma.session.update({
      where: { token: session.accessToken.token },
      data: { accessExpiresAt: new Date(0) },
    });
    const response = await proxy(new NextRequest('http://localhost:3000/busy/dashboard', {
      headers: {
        cookie: `auth_token=${session.accessToken.token}; refreshToken=${session.refreshToken.token}`,
      },
    }));
    const access = response.cookies.get('auth_token')!;
    const refresh = response.cookies.get('refreshToken')!;
    expect(access.maxAge).toBe(900);
    expect(refresh.maxAge).toBe(2_592_000);
    expect((await getMobileMe(getRequest('/api/mobile/v1/auth/me', access.value))).status).toBe(200);
    await webLogout(new NextRequest('http://localhost:3000/api/auth/logout', {
      method: 'POST', headers: { cookie: `refreshToken=${refresh.value}` },
    }));
    const replay = await postMobileRefresh(jsonRequest('/api/mobile/v1/auth/refresh', {
      refreshToken: refresh.value,
    }));
    expect(replay.status).toBe(401);
  });

  it('rejects Mobile v1 access after the active tenant membership is deactivated', async () => {
    const tenant = await prisma.tenant.create({
      data: {
        nombre: 'Synthetic Mobile Tenant Isolation',
        slug: `mobile-isolation-${Date.now()}`,
      },
    });

    try {
      const membership = await prisma.tenantMembership.create({
        data: {
          tenantId: tenant.tenantId,
          userId: TEST_USER_ID,
          tenantRole: 'manager',
          isActive: true,
        },
      });
      const session = await loginThroughSdk();
      await prisma.session.updateMany({
        where: { token: session.accessToken.token },
        data: { activeTenantId: tenant.tenantId },
      });
      await prisma.tenantMembership.update({
        where: { membershipId: membership.membershipId },
        data: { isActive: false },
      });

      const response = await getMobileTenants(
        getRequest(
          '/api/mobile/v1/auth/tenants',
          session.accessToken.token,
          tenant.tenantId,
        ),
      );

      expect(response.status).toBe(403);
      expect(await readJson(response)).toMatchObject({ error: 'Contexto de tenant inválido' });
    } finally {
      await prisma.tenant.delete({ where: { tenantId: tenant.tenantId } });
    }
  });

  it('admin revocation invalidates Better Auth and legacy sessions and their refresh tokens', async () => {
    const session = await loginThroughSdk();
    const legacySession = await prisma.userSession.create({
      data: {
        userId: TEST_USER_ID,
        token: `synthetic-legacy-session-${Date.now()}`,
        isActive: true,
        expiresAt: new Date(Date.now() + 60_000),
      },
    });

    const [betterAuthCount, legacyCount] = await Promise.all([
      prisma.session.count({ where: { userId: TEST_USER_ID } }),
      prisma.userSession.count({
        where: { userId: TEST_USER_ID, isActive: true },
      }),
    ])
    const expectedRevokedCount = betterAuthCount + legacyCount

    const result = await revokeAdminUserSessions(
      { userId: TEST_USER_ID },
      {
        userId: TEST_USER_ID,
        name: 'Synthetic Mobile v1 Admin',
        email: TEST_EMAIL,
        role: 'admin',
        isActive: true,
      },
    );

    expect(result).toMatchObject({ revoked: expectedRevokedCount })
    await expect(
      prisma.session.findUnique({ where: { token: session.accessToken.token } }),
    ).resolves.toBeNull();
    await expect(
      prisma.userSession.findUnique({ where: { id: legacySession.id } }),
    ).resolves.toMatchObject({ isActive: false });

    const refresh = await postMobileRefresh(jsonRequest('/api/mobile/v1/auth/refresh', {
      refreshToken: session.refreshToken.token,
    }));
    expect(refresh.status).toBe(401);
    expect((await readJson(refresh)).code).toBe('SESSION_EXPIRED');
  });

  it('rotates tokens atomically, rejects replay, and logs out only the current session', async () => {
    const firstSession = await loginThroughSdk();
    const secondSession = await loginThroughSdk();

    const firstMe = await getMobileMe(
      getRequest('/api/mobile/v1/auth/me', firstSession.accessToken.token),
    );
    expect(firstMe.status).toBe(200);
    expect(firstSession.accessToken.expiresInSeconds).toBe(900);
    expect(firstSession.refreshToken.expiresInSeconds).toBeGreaterThan(2_591_990);
    await prisma.session.update({
      where: { token: firstSession.accessToken.token },
      data: { accessExpiresAt: new Date(Date.now() - 1_000) },
    });
    const expired = await getMobileMe(
      getRequest('/api/mobile/v1/auth/me', firstSession.accessToken.token),
    );
    expect(expired.status).toBe(401);

    const concurrentRefreshes = await Promise.all([
      postMobileRefresh(jsonRequest('/api/mobile/v1/auth/refresh', {
        refreshToken: firstSession.refreshToken.token,
      })),
      postMobileRefresh(jsonRequest('/api/mobile/v1/auth/refresh', {
        refreshToken: firstSession.refreshToken.token,
      })),
    ]);
    const refreshStatuses = concurrentRefreshes
      .map((response) => response.status)
      .sort((left, right) => left - right);
    expect(refreshStatuses).toEqual([200, 401]);

    const successfulRefresh = concurrentRefreshes.find((response) => response.status === 200);
    const rejectedRefresh = concurrentRefreshes.find((response) => response.status === 401);
    expect(successfulRefresh).toBeDefined();
    expect(rejectedRefresh).toBeDefined();

    const rotatedBody = await readJson(successfulRefresh!);
    const rotatedTokens = TokenPairFromJSON(rotatedBody) as MobileTokenPair;
    expect(rotatedTokens.accessToken.expiresInSeconds).toBe(900);
    expect(rotatedTokens.refreshToken.expiresInSeconds).toBe(2_592_000);
    expect(rotatedTokens.accessToken.token).not.toBe(firstSession.accessToken.token);
    expect(rotatedTokens.refreshToken.token).not.toBe(firstSession.refreshToken.token);

    const deadlines = await prisma.session.findUniqueOrThrow({
      where: { token: rotatedTokens.accessToken.token },
      select: { updatedAt: true, accessExpiresAt: true, refreshExpiresAt: true },
    });
    expect(deadlines.accessExpiresAt?.getTime()).toBe(deadlines.updatedAt.getTime() + 900_000);
    expect(deadlines.refreshExpiresAt?.getTime()).toBe(deadlines.updatedAt.getTime() + 2_592_000_000);

    const replay = await postMobileRefresh(jsonRequest('/api/mobile/v1/auth/refresh', {
      refreshToken: firstSession.refreshToken.token,
    }));
    expect(replay.status).toBe(401);
    expect((await readJson(replay)).code).toBe('SESSION_EXPIRED');

    const staleAccess = await getMobileMe(
      getRequest('/api/mobile/v1/auth/me', firstSession.accessToken.token),
    );
    expect(staleAccess.status).toBe(401);

    const rotatedMe = await getMobileMe(
      getRequest('/api/mobile/v1/auth/me', rotatedTokens.accessToken.token),
    );
    expect(rotatedMe.status).toBe(200);

    const logout = await postMobileLogout(
      jsonRequest(
        '/api/mobile/v1/auth/logout',
        {},
        rotatedTokens.accessToken.token,
      ),
    );
    expect(logout.status).toBe(200);
    expect(await logout.json()).toEqual({
      success: true,
      message: 'Logout exitoso',
    });

    const revokedMe = await getMobileMe(
      getRequest('/api/mobile/v1/auth/me', rotatedTokens.accessToken.token),
    );
    expect(revokedMe.status).toBe(401);

    const otherSessionMe = await getMobileMe(
      getRequest('/api/mobile/v1/auth/me', secondSession.accessToken.token),
    );
    expect(otherSessionMe.status).toBe(200);

    const storedRefreshToken = await prisma.session.findFirst({
      where: { userId: TEST_USER_ID, mobileRefreshTokenHash: { not: null } },
      select: { token: true, mobileRefreshTokenHash: true },
      orderBy: { createdAt: 'desc' },
    });
    expect(storedRefreshToken?.token).not.toContain(secondSession.refreshToken.token);
    expect(storedRefreshToken?.mobileRefreshTokenHash).not.toBe(
      secondSession.refreshToken.token,
    );
  });
});
