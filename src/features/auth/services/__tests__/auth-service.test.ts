/**
 * @description Tests TDD para AuthService mobile-ready.
 *
 * El servicio NO debe depender de cookies()/headers(); las acciones web
 * serán adaptadores que escriben cookies por fuera del servicio.
 *
 * @module features/auth/services/__tests__/auth-service.test
 */
import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/prisma', () => ({
  prisma: {
    user: {
      findUnique: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
      findMany: vi.fn(),
    },
    userSession: {
      create: vi.fn(),
      findFirst: vi.fn(),
      deleteMany: vi.fn(),
      updateMany: vi.fn(),
    },
    session: {
      findUnique: vi.fn(),
      updateMany: vi.fn(),
      findFirst: vi.fn(),
      deleteMany: vi.fn(),
    },
    userActivityLog: {
      create: vi.fn(),
    },
    notification: {
      create: vi.fn(),
    },
    tenantMembership: {
      findUnique: vi.fn(),
      findFirst: vi.fn(),
      findMany: vi.fn(),
    },
    tenantLicense: {
      findFirst: vi.fn(),
    },
  },
}));

// resolveTenantContext (auth-middleware) usa prismaPlatform tras AS-02; alias al
// mismo mock para que la resolución de tenant quede determinista en units.
vi.mock('@/lib/db/platform-prisma', async () => {
  const { prisma } = await import('@/lib/prisma');
  return { prismaPlatform: prisma, default: prisma };
});

vi.mock('@/features/auth/services/credential-lock', () => ({
  withCredentialLock: vi.fn(async (_id, operation) => operation((await import('@/lib/prisma')).prisma)),
}));

vi.mock('@/lib/better-auth', () => ({
  auth: { api: { signInEmail: vi.fn() } },
  createTransactionalAuth: vi.fn(() => ({ api: { signInEmail: vi.mocked(auth.api.signInEmail) } })),
}));

vi.mock('bcryptjs', () => ({
  default: { compare: vi.fn() },
}));

vi.mock('jsonwebtoken', () => ({
  default: {
    sign: vi.fn(),
    verify: vi.fn(),
  },
}));

vi.mock('@/lib/secrets', () => ({
  getJwtSecret: vi.fn(() => 'test-secret'),
  getRefreshJwtSecret: vi.fn(() => 'test-refresh-secret'),
}));

import bcrypt from 'bcryptjs';
import { auth } from '@/lib/better-auth';
import jwt from 'jsonwebtoken';
import { prisma } from '@/lib/prisma';
import { ActionError } from '@/lib/server-actions';
import { AuthService } from '../auth-service';
import { ONBOARDING_SESSION_TENANT } from '@/lib/auth/session-scope';

function createMockUser(overrides: Record<string, unknown> = {}) {
  return {
    userId: 'user-1',
    name: 'Test User',
    email: 'test@example.com',
    password: '$2a$12$hashedpassword',
    role: 'regularUser',
    isActive: true,
    expiresAt: null,
    lockedUntil: null,
    loginAttempts: 0,
    onboardingStatus: null,
    ...overrides,
  };
}

describe('AuthService.logout', () => {
  it('revokes only the presented Better Auth session and disables legacy JWT sessions', async () => {
    vi.mocked(prisma.session.deleteMany).mockResolvedValue({ count: 1 } as never);
    vi.mocked(prisma.userSession.updateMany).mockResolvedValue({ count: 1 } as never);
    vi.mocked(prisma.userActivityLog.create).mockResolvedValue({} as never);

    await AuthService.logout({
      user: {
        userId: 'user-1',
        name: 'Test User',
        email: 'test@example.com',
        role: 'admin',
        isActive: true,
      },
      sessionToken: 'current-session-token',
    });

    expect(prisma.session.deleteMany).toHaveBeenCalledWith({
      where: { token: 'current-session-token', userId: 'user-1' },
    });
    expect(prisma.session.deleteMany).not.toHaveBeenCalledWith({ where: { userId: 'user-1' } });
    expect(prisma.userSession.updateMany).toHaveBeenCalledWith({
      where: { userId: 'user-1', isActive: true },
      data: { isActive: false },
    });
  });
});

describe('AuthService.refresh', () => {
  it('rejects refresh for an expired tenant license without deactivating the global user', async () => {
    vi.mocked(prisma.session.findFirst).mockResolvedValue({
      id: 'expired-tenant-session',
      userId: 'user-1',
      activeTenantId: 'tenant-expired',
      expiresAt: new Date(Date.now() + 60_000),
    } as never);
    vi.mocked(prisma.user.findUnique).mockResolvedValue(createMockUser() as never);
    vi.mocked(prisma.tenantMembership.findUnique).mockResolvedValue({
      tenantId: 'tenant-expired',
      userId: 'user-1',
      tenantRole: 'manager',
      isActive: true,
    } as never);
    vi.mocked(prisma.tenantLicense.findFirst).mockResolvedValue(null);

    await expect(AuthService.refresh({ refreshToken: 'expired-tenant-refresh' }))
      .rejects.toMatchObject({ code: 'LICENSE_EXPIRED' });
    expect(prisma.user.updateMany).not.toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ isActive: false }),
      }),
    );
  });

  it('refreshes a session when a stale expiry belongs to another tenant license', async () => {
    const refreshToken = 'tenant-2-refresh';
    vi.mocked(prisma.session.findFirst).mockResolvedValue({
      id: 'tenant-2-session',
      userId: 'user-1',
      activeTenantId: 'tenant-2',
      expiresAt: new Date(Date.now() + 60_000),
    } as never);
    vi.mocked(prisma.user.findUnique).mockResolvedValue(createMockUser({
      expiresAt: new Date(Date.now() - 60_000),
    }) as never);
    vi.mocked(prisma.tenantMembership.findUnique).mockResolvedValue({
      tenantId: 'tenant-2',
      userId: 'user-1',
      tenantRole: 'manager',
      isActive: true,
    } as never);
    vi.mocked(prisma.tenantLicense.findFirst).mockResolvedValue({
      maxUsuarios: 10,
      maxAlmacenes: 5,
      maxProductos: 500,
      expiracion: new Date(Date.now() + 86_400_000),
      features: {},
    } as never);
    vi.mocked(prisma.session.updateMany).mockResolvedValue({ count: 1 } as never);

    await expect(AuthService.refresh({ refreshToken })).resolves.toMatchObject({
      accessTokenMaxAge: 900,
      refreshTokenMaxAge: 2_592_000,
    });
  });

  it('rejects an onboarding-only refresh even with a tenant override after activation', async () => {
    vi.clearAllMocks();
    vi.mocked(prisma.session.findFirst).mockResolvedValue({
      id: 'onboarding-session', userId: 'user-1', activeTenantId: ONBOARDING_SESSION_TENANT,
      expiresAt: new Date(Date.now() + 60_000),
    } as never);
    vi.mocked(prisma.user.findUnique).mockResolvedValue(createMockUser() as never);
    await expect(AuthService.refresh({ refreshToken: 'pending-refresh', client: { tenantId: 'tenant-1' } }))
      .rejects.toMatchObject({ code: 'SESSION_EXPIRED' });
    expect(prisma.session.updateMany).not.toHaveBeenCalled();
  });
  it('rotates a Better Auth session atomically and never touches legacy sessions', async () => {
    const refreshToken = 'one-time-refresh-token';
    const now = new Date();
    vi.mocked(prisma.session.findFirst).mockResolvedValue({
      id: 'better-auth-session',
      userId: 'user-1',
      activeTenantId: null,
      expiresAt: new Date(now.getTime() + 60_000),
    } as never);
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      userId: 'user-1',
      isActive: true,
      expiresAt: null,
      role: 'admin',
    } as never);
    vi.mocked(prisma.session.updateMany).mockResolvedValue({ count: 1 } as never);

    const result = await AuthService.refresh({ refreshToken, client: {} });
    const refreshHash = createHash('sha256').update(refreshToken).digest('hex');

    expect(prisma.session.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { mobileRefreshTokenHash: refreshHash },
      }),
    );
    expect(result.accessToken).not.toBe(refreshToken);
    expect(result.refreshToken).not.toBe(refreshToken);
    expect(prisma.userSession.deleteMany).not.toHaveBeenCalled();
    expect(prisma.userSession.create).not.toHaveBeenCalled();
  });
});

describe('AuthService.login', () => {
  it('rejects login to an expired tenant without mutating the global user expiry', async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue(
      createMockUser({ role: 'regularUser' }) as never,
    );
    vi.mocked(bcrypt.compare).mockResolvedValue(true as never);
    vi.mocked(prisma.user.updateMany).mockResolvedValue({ count: 1 } as never);
    vi.mocked(prisma.tenantMembership.findFirst).mockResolvedValue({
      tenantId: 'tenant-expired',
      tenantRole: 'manager',
      isActive: true,
    } as never);
    vi.mocked(prisma.tenantLicense.findFirst).mockResolvedValue(null);
    vi.mocked(auth.api.signInEmail).mockResolvedValue({
      token: 'better-auth-token',
    } as never);

    await expect(AuthService.login({
      input: { email: 'test@example.com', password: 'secret123' },
    })).rejects.toMatchObject({ code: 'LICENSE_EXPIRED' });
    expect(prisma.user.updateMany).not.toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ expiresAt: expect.anything() }),
      }),
    );
  });

  it('does not treat one tenant license expiry as a global user expiry', async () => {
    const user = createMockUser({
      expiresAt: new Date(Date.now() - 60_000),
      role: 'regularUser',
    });
    const tenantLicenseExpiresAt = new Date(Date.now() + 86_400_000);
    vi.mocked(prisma.user.findUnique).mockResolvedValue(user as never);
    vi.mocked(bcrypt.compare).mockResolvedValue(true as never);
    vi.mocked(prisma.user.updateMany).mockResolvedValue({ count: 1 } as never);
    vi.mocked(prisma.tenantMembership.findFirst).mockResolvedValue({
      tenantId: 'tenant-2',
      tenantRole: 'manager',
      isActive: true,
    } as never);
    vi.mocked(prisma.tenantLicense.findFirst).mockResolvedValue({
      maxUsuarios: 10,
      maxAlmacenes: 5,
      maxProductos: 500,
      expiracion: tenantLicenseExpiresAt,
      features: { productos: true },
    } as never);
    vi.mocked(prisma.userActivityLog.create).mockResolvedValue({} as never);

    const result = await AuthService.login({
      input: { email: 'test@example.com', password: 'secret123' },
    });

    expect(result.user.tenantId).toBe('tenant-2');
    expect(result.user.expiresAt).toEqual(tenantLicenseExpiresAt);
    expect(prisma.user.updateMany).not.toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ expiresAt: expect.anything() }),
      }),
    );
  });

  it('uses a Better Auth session as access token and persists only a refresh hash', async () => {
    const user = createMockUser({ role: 'admin' });
    const expiresAt = new Date(Date.now() + 60_000);
    vi.mocked(prisma.user.findUnique).mockResolvedValue(user as never);
    vi.mocked(bcrypt.compare).mockResolvedValue(true as never);
    vi.mocked(prisma.user.updateMany).mockResolvedValue({ count: 1 } as never);
    vi.mocked(prisma.userActivityLog.create).mockResolvedValue({} as never);
    vi.mocked(prisma.session.findUnique).mockResolvedValue({
      id: 'better-auth-session',
      token: 'better-auth-access-token',
      expiresAt,
    } as never);
    vi.mocked(prisma.session.updateMany).mockResolvedValue({ count: 1 } as never);
    vi.mocked(auth.api.signInEmail).mockResolvedValue({
      token: 'better-auth-access-token',
      session: { id: 'better-auth-session' },
      user: { id: 'user-1' },
    } as never);

    const result = await AuthService.login({
      input: { email: 'test@example.com', password: 'secret123' },
      client: {},
    });

    expect(auth.api.signInEmail).toHaveBeenCalledWith(
      expect.objectContaining({ body: { email: 'test@example.com', password: 'secret123' } }),
    );
    expect(result.tokens.accessToken).toBe('better-auth-access-token');
    expect(result.tokens.refreshToken).not.toBe('better-auth-access-token');
    expect(prisma.session.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: 'better-auth-session' }),
        data: expect.objectContaining({
          mobileRefreshTokenHash: expect.stringMatching(/^[a-f0-9]{64}$/),
        }),
      }),
    );
    expect(prisma.userSession.create).not.toHaveBeenCalled();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    // clearAllMocks no vacía la cola de mockReturnValueOnce; sin el reset,
    // valores sin consumir de tests previos se filtran al siguiente test.
    vi.mocked(jwt.sign).mockReset().mockReturnValue('unused-token' as never);
    vi.mocked(auth.api.signInEmail).mockReset().mockResolvedValue({
      token: 'access-token',
      session: { id: 'better-auth-session' },
      user: { id: 'user-1' },
    } as never);
    vi.mocked(prisma.session.findUnique).mockReset().mockResolvedValue({
      id: 'better-auth-session',
      token: 'access-token',
      expiresAt: new Date(Date.now() + 60_000),
    } as never);
    vi.mocked(prisma.session.updateMany).mockReset().mockResolvedValue({ count: 1 } as never);
    vi.mocked(prisma.session.deleteMany).mockReset().mockResolvedValue({ count: 1 } as never);
  });

  it('returns token payload for valid credentials without touching cookies', async () => {
    const user = createMockUser();
    const licenseExpiresAt = new Date(Date.now() + 86_400_000);

    vi.mocked(prisma.user.findUnique).mockResolvedValue(user as never);
    vi.mocked(bcrypt.compare).mockResolvedValue(true as never);
    vi.mocked(prisma.user.updateMany).mockResolvedValue({ count: 1 } as never);
    vi.mocked(prisma.tenantMembership.findFirst).mockResolvedValue({
      tenantId: 'tenant-1',
      tenantRole: 'manager',
      isActive: true,
    } as never);
    vi.mocked(prisma.tenantLicense.findFirst).mockResolvedValue({
      maxUsuarios: 10,
      maxAlmacenes: 5,
      maxProductos: 500,
      expiracion: licenseExpiresAt,
      features: { productos: true },
    } as never);
    vi.mocked(prisma.userSession.create).mockResolvedValue({ id: 'session-1' } as never);
    vi.mocked(prisma.userActivityLog.create).mockResolvedValue({} as never);

    const result = await AuthService.login({
      input: { email: 'test@example.com', password: 'secret123' },
      client: { ipAddress: '127.0.0.1', userAgent: 'vitest' },
    });

    expect(result.tokens.accessToken).toBe('access-token');
    expect(result.tokens.refreshToken).not.toBe('refresh-token');
    expect(result.user.password).toBeUndefined();
    expect(result.user.tenantId).toBe('tenant-1');
    expect(result.user.tenantRole).toBe('manager');
    expect(result.user.planFeatures).toEqual({ productos: true });
    // AuthService.login ahora expone los permisos efectivos al cliente (PG-05 hallazgo #5).
    expect(result.user.permissions).toContain('ventas.venta.registrar');
    expect(Array.isArray(result.user.permissions)).toBe(true);
    expect(auth.api.signInEmail).toHaveBeenCalled();
    expect(prisma.userSession.create).not.toHaveBeenCalled();
  });

  it('throws INVALID_CREDENTIALS and increments attempts when password is wrong', async () => {
    const user = createMockUser({ loginAttempts: 1 });

    vi.mocked(prisma.user.findUnique).mockResolvedValue(user as never);
    vi.mocked(auth.api.signInEmail).mockRejectedValue(
      Object.assign(new Error('invalid credentials'), {
        name: 'APIError',
        body: { code: 'INVALID_EMAIL_OR_PASSWORD' },
      }),
    );
    vi.mocked(prisma.user.updateMany).mockResolvedValue({ count: 1 } as never);

    await expect(
      AuthService.login({
        input: { email: 'test@example.com', password: 'wrong' },
        client: {},
      }),
    ).rejects.toMatchObject({ code: 'INVALID_CREDENTIALS' } satisfies Partial<ActionError>);

    expect(prisma.user.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { userId: 'user-1' },
        data: expect.objectContaining({ loginAttempts: 2 }),
      }),
    );
    expect(prisma.userSession.create).not.toHaveBeenCalled();
  });

  it('throws NO_TENANT for regular users without active tenant context', async () => {
    const user = createMockUser({ role: 'regularUser' });

    vi.mocked(prisma.user.findUnique).mockResolvedValue(user as never);
    vi.mocked(bcrypt.compare).mockResolvedValue(true as never);
    vi.mocked(prisma.user.updateMany).mockResolvedValue({ count: 1 } as never);
    vi.mocked(prisma.tenantMembership.findFirst).mockResolvedValue(null as never);

    await expect(
      AuthService.login({
        input: { email: 'test@example.com', password: 'secret123' },
        client: {},
      }),
    ).rejects.toMatchObject({ code: 'NO_TENANT' } satisfies Partial<ActionError>);

    expect(prisma.userSession.create).not.toHaveBeenCalled();
  });

  it('allows an active salesAgent without tenant and returns its safe redirect', async () => {
    const user = createMockUser({ role: 'salesAgent', isActive: true });

    vi.mocked(prisma.user.findUnique).mockResolvedValue(user as never);
    vi.mocked(bcrypt.compare).mockResolvedValue(true as never);
    vi.mocked(prisma.user.updateMany).mockResolvedValue({ count: 1 } as never);
    vi.mocked(prisma.tenantMembership.findFirst).mockResolvedValue(null as never);
    vi.mocked(prisma.userSession.create).mockResolvedValue({ id: 'session-agent' } as never);
    vi.mocked(prisma.userActivityLog.create).mockResolvedValue({} as never);

    const result = await AuthService.login({
      input: { email: 'test@example.com', password: 'secret123' },
      client: {},
    });

    expect(result.user.role).toBe('salesAgent');
    expect(result.user.tenantId).toBeUndefined();
    expect(result.redirectTo).toBe('/sales-agent/referidos');
  });

  it('does not resolve or expose tenant context for an active salesAgent', async () => {
    const user = createMockUser({ role: 'salesAgent', isActive: true });

    vi.mocked(prisma.user.findUnique).mockResolvedValue(user as never);
    vi.mocked(bcrypt.compare).mockResolvedValue(true as never);
    vi.mocked(prisma.user.updateMany).mockResolvedValue({ count: 1 } as never);
    vi.mocked(prisma.tenantMembership.findFirst).mockResolvedValue({
      tenantId: 'tenant-stale',
      tenantRole: 'manager',
      isActive: true,
    } as never);
    vi.mocked(prisma.userSession.create).mockResolvedValue({ id: 'session-agent' } as never);
    vi.mocked(prisma.userActivityLog.create).mockResolvedValue({} as never);

    const result = await AuthService.login({
      input: { email: 'test@example.com', password: 'secret123' },
      client: {},
    });

    expect(result.user).not.toHaveProperty('tenantId');
    expect(prisma.tenantMembership.findFirst).not.toHaveBeenCalled();
  });

  it('keeps a pending salesAgent in onboarding instead of returning an app redirect', async () => {
    const user = createMockUser({
      role: 'regularUser',
      isActive: false,
      onboardingStatus: 'awaiting_sales_agent_approval',
    });

    vi.mocked(prisma.user.findUnique).mockResolvedValue(user as never);
    vi.mocked(bcrypt.compare).mockResolvedValue(true as never);
    vi.mocked(prisma.user.updateMany).mockResolvedValue({ count: 1 } as never);
    vi.mocked(prisma.tenantMembership.findFirst).mockResolvedValue(null as never);
    vi.mocked(prisma.userSession.create).mockResolvedValue({ id: 'session-pending' } as never);
    vi.mocked(prisma.userActivityLog.create).mockResolvedValue({} as never);
    vi.mocked(jwt.sign).mockReturnValueOnce('onboarding-token' as never);

    const result = await AuthService.login({
      input: { email: 'test@example.com', password: 'secret123' },
      client: {},
    });

    expect(result.redirectTo).toBe('/onboarding');
    expect(result.onboardingToken).toBe('onboarding-token');
    expect(prisma.session.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ activeTenantId: ONBOARDING_SESSION_TENANT }),
    }));
  });

  it('rejects an inactive user whose stale onboarding has an active membership', async () => {
    const user = createMockUser({ isActive: false, onboardingStatus: 'awaiting_manager_approval' });
    vi.mocked(prisma.user.findUnique).mockResolvedValue(user as never);
    vi.mocked(prisma.tenantMembership.findFirst).mockResolvedValue({ membershipId: 'm1' } as never);
    vi.mocked(prisma.user.updateMany).mockResolvedValue({ count: 1 } as never);
    await expect(AuthService.login({ input: { email: user.email, password: 'secret123' } }))
      .rejects.toMatchObject({ code: 'USER_INACTIVE' });
    expect(auth.api.signInEmail).not.toHaveBeenCalled();
  });

  it('sends an admin with a stale mid-onboarding status to /admin, not onboarding', async () => {
    const user = createMockUser({
      role: 'admin',
      isActive: true,
      onboardingStatus: 'pending_email_verification',
    });

    vi.mocked(prisma.user.findUnique).mockResolvedValue(user as never);
    vi.mocked(bcrypt.compare).mockResolvedValue(true as never);
    vi.mocked(prisma.user.updateMany).mockResolvedValue({ count: 1 } as never);
    vi.mocked(prisma.userSession.create).mockResolvedValue({ id: 'session-admin' } as never);
    vi.mocked(prisma.userActivityLog.create).mockResolvedValue({} as never);

    const result = await AuthService.login({
      input: { email: 'test@example.com', password: 'secret123' },
      client: {},
    });

    expect(result.redirectTo).toBe('/admin');
    expect(result.onboardingToken).toBeUndefined();
    expect(prisma.tenantMembership.findFirst).toHaveBeenCalled();
  });

  it('does not expose an onboarding token for users with an active tenant', async () => {
    const user = createMockUser({ role: 'admin' });
    const licenseExpiresAt = new Date(Date.now() + 86_400_000);

    vi.mocked(prisma.user.findUnique).mockResolvedValue(user as never);
    vi.mocked(bcrypt.compare).mockResolvedValue(true as never);
    vi.mocked(prisma.user.updateMany).mockResolvedValue({ count: 1 } as never);
    vi.mocked(prisma.tenantMembership.findFirst).mockResolvedValue({
      tenantId: 'tenant-1',
      tenantRole: 'admin',
      isActive: true,
    } as never);
    vi.mocked(prisma.tenantLicense.findFirst).mockResolvedValue({
      maxUsuarios: 10,
      maxAlmacenes: 5,
      maxProductos: 500,
      expiracion: licenseExpiresAt,
      features: { productos: true },
    } as never);
    vi.mocked(prisma.userSession.create).mockResolvedValue({ id: 'session-admin' } as never);
    vi.mocked(prisma.userActivityLog.create).mockResolvedValue({} as never);

    const result = await AuthService.login({
      input: { email: 'test@example.com', password: 'secret123' },
      client: {},
    });

    expect(result.redirectTo).toBe('/admin');
    expect(result.onboardingToken).toBeUndefined();
  });

  it('unbounces a worker already approved: active membership self-heals stale onboarding status', async () => {
    const user = createMockUser({
      role: 'regularUser',
      isActive: true,
      onboardingStatus: 'awaiting_manager_approval',
    });
    const licenseExpiresAt = new Date(Date.now() + 86_400_000);

    vi.mocked(prisma.user.findUnique).mockResolvedValue(user as never);
    vi.mocked(bcrypt.compare).mockResolvedValue(true as never);
    vi.mocked(prisma.tenantMembership.findFirst).mockResolvedValue({
      membershipId: 'mem-1',
      tenantId: 'tenant-1',
      tenantRole: 'dependiente',
      isActive: true,
    } as never);
    vi.mocked(prisma.tenantLicense.findFirst).mockResolvedValue({
      maxUsuarios: 10,
      maxAlmacenes: 5,
      maxProductos: 500,
      expiracion: licenseExpiresAt,
      features: { productos: true },
    } as never);
    vi.mocked(prisma.user.updateMany).mockResolvedValue({ count: 1 } as never);
    vi.mocked(prisma.userSession.create).mockResolvedValue({ id: 'session-worker' } as never);
    vi.mocked(prisma.userActivityLog.create).mockResolvedValue({} as never);

    const result = await AuthService.login({
      input: { email: 'test@example.com', password: 'secret123' },
      client: {},
    });

    expect(result.redirectTo).toBe('/busy/dashboard');
    expect(result.onboardingToken).toBeUndefined();
    expect(result.user.onboardingStatus).toBeNull();
    expect(prisma.user.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { userId: 'user-1', onboardingStatus: { not: null } },
        data: { onboardingStatus: null },
      }),
    );
  });
});
