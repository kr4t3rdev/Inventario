/**
 * @description Tests para getCurrentUser — unificación de tenant context.
 *
 * Comportamiento esperado:
 * 1. JWT con tenantId/tenantRole → usar ese contexto
 * 2. JWT con tenantId pero membresía inactiva en DB → user sin tenant
 * 3. JWT sin tenantId → fallback a resolveTenantContext (primera activa)
 * 4. JWT inválido o ausente → null
 * 5. Sesión inactiva en DB → null
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const fixtureAccess = 'synthetic-access';

const mocks = vi.hoisted(() => {
  const cookieGet = vi.fn();
  const headerGet = vi.fn();
  return {
    cookieGet,
    headerGet,
    prisma: {
      userSession: { findUnique: vi.fn(), update: vi.fn() },
      session: { findUnique: vi.fn() },
      user: { findUnique: vi.fn() },
      tenantMembership: { findUnique: vi.fn(), findFirst: vi.fn() },
      tenantLicense: { findFirst: vi.fn() },
    },
    jwt: { verify: vi.fn(), sign: vi.fn() },
  };
});

vi.mock("next/headers", () => ({
  cookies: vi.fn(() => ({ get: mocks.cookieGet })),
  headers: vi.fn(() => ({ get: mocks.headerGet })),
}));

vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));

// resolveTenantContext (auth-middleware) usa prismaPlatform tras AS-02; alias al
// mismo mock para que la resolución de contexto quede determinista en units.
vi.mock("@/lib/db/platform-prisma", () => ({ prismaPlatform: mocks.prisma }));

vi.mock("jsonwebtoken", () => ({ default: mocks.jwt }));
vi.mock("@/lib/better-auth", () => ({ auth: { api: { getSession: vi.fn() } } }));

vi.mock("@/lib/secrets", () => ({
  getJwtSecret: vi.fn(() => "test-secret"),
  getRefreshJwtSecret: vi.fn(() => "test-refresh-secret"),
}));

import { auth } from "@/lib/better-auth";
import { getCurrentUser } from "../get-current-user";
import { getVerifiedSessionId } from "@/lib/auth/verified-session";
import { ONBOARDING_SESSION_TENANT } from "@/lib/auth/session-scope";

function setValidBetterAuthSession(userId = "u1", activeTenantId: string | null = null) {
  const expiresAt = new Date(Date.now() + 60_000);
  vi.mocked(auth.api.getSession).mockResolvedValue({
    user: { id: userId },
    session: { id: "session-1", userId },
  } as never);
  mocks.prisma.session.findUnique.mockResolvedValue({ id: "session-1", userId, activeTenantId, expiresAt });
}

function setValidJwtCookie(payload: Record<string, unknown>) {
  mocks.cookieGet.mockReturnValue({
    name: "auth_token",
    value: "valid.jwt.token",
  });
  mocks.jwt.verify.mockReturnValue(payload);
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.prisma.userSession.update.mockResolvedValue({});
  setValidBetterAuthSession();
  mocks.prisma.tenantMembership.findUnique.mockResolvedValue(null);
  mocks.prisma.tenantMembership.findFirst.mockResolvedValue(null);
  mocks.prisma.tenantLicense.findFirst.mockResolvedValue(null);
});

describe("getCurrentUser", () => {
  it("rejects an onboarding session even after its user is activated", async () => {
    mocks.cookieGet.mockReturnValue({ name: "auth_token", value: "opaque-session-token" });
    setValidBetterAuthSession("u1", ONBOARDING_SESSION_TENANT);
    mocks.prisma.user.findUnique.mockResolvedValue({ userId: "u1", name: "User", email: "u@test.com", role: "admin", isActive: true });
    expect(await getCurrentUser()).toBeNull();
  });
  it("accepts opaque Better Auth session tokens from httpOnly cookies", async () => {
    mocks.cookieGet.mockReturnValue({ name: "auth_token", value: "opaque-session-token" });
    vi.mocked(auth.api.getSession).mockResolvedValue({
      user: { id: "u1" },
      session: { id: "session-1", userId: "u1" },
    } as never);
    mocks.prisma.session.findUnique.mockResolvedValue({
      id: "session-1",
      userId: "u1",
      activeTenantId: null,
      expiresAt: new Date(Date.now() + 60_000),
    });
    mocks.prisma.user.findUnique.mockResolvedValue({
      userId: "u1",
      name: "User",
      email: "u@test.com",
      role: "admin",
      isActive: true,
    });

    const user = await getCurrentUser();

    expect(auth.api.getSession).toHaveBeenCalledWith(
      expect.objectContaining({ headers: expect.any(Headers) }),
    );
    expect(user?.userId).toBe("u1");
    expect(user && getVerifiedSessionId(user)).toBe("session-1");
    expect(user).not.toHaveProperty("sessionId");
    expect(mocks.prisma.userSession.findUnique).not.toHaveBeenCalled();
  });

  it("requires a persisted access and refresh window for Server Actions", async () => {
    mocks.cookieGet.mockReturnValue({ value: fixtureAccess });
    mocks.prisma.session.findUnique.mockResolvedValue(null);
    expect(await getCurrentUser()).toBeNull();
    expect(mocks.prisma.session.findUnique).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        token: fixtureAccess, accessExpiresAt: { gt: expect.any(Date) },
        refreshExpiresAt: { gt: expect.any(Date) }, expiresAt: { gt: expect.any(Date) },
      }),
    }));
  });

  it("aplica la vigencia de la cuenta a una sesión válida de Server Actions", async () => {
    mocks.cookieGet.mockReturnValue({ value: fixtureAccess });
    mocks.prisma.user.findUnique.mockResolvedValue({
      userId: "u1", name: "User", email: "u@test.com", role: "user",
      isActive: true, expiresAt: new Date(Date.now() - 1),
    });
    expect(await getCurrentUser()).toBeNull();
  });

  it("devuelve null si no hay cookie auth_token", async () => {
    mocks.cookieGet.mockReturnValue(undefined);
    const user = await getCurrentUser();
    expect(user).toBeNull();
  });

  it("devuelve null si Better Auth no encuentra una sesión", async () => {
    mocks.cookieGet.mockReturnValue({
      name: "auth_token",
      value: "bad.token",
    });
    vi.mocked(auth.api.getSession).mockResolvedValue(null as never);
    const user = await getCurrentUser();
    expect(user).toBeNull();
  });

  it("usa el tenant activo persistido cuando la membresía sigue vigente", async () => {
    setValidBetterAuthSession("u1", "tenant-X");
    setValidJwtCookie({
      userId: "u1",
      email: "u@test.com",
      tenantId: "tenant-X",
      tenantRole: "manager",
    });
    mocks.prisma.userSession.findUnique.mockResolvedValue({
      isActive: true,
      expiresAt: null,
      userId: "u1",
    });
    mocks.prisma.user.findUnique.mockResolvedValue({
      userId: "u1",
      name: "User",
      email: "u@test.com",
      role: "user",
      isActive: true,
    });
    mocks.prisma.tenantMembership.findUnique.mockResolvedValue({
      membershipId: "m1",
      tenantId: "tenant-X",
      userId: "u1",
      tenantRole: "manager",
      isActive: true,
    });
    mocks.prisma.tenantLicense.findFirst.mockResolvedValue({
      plan: { nombre: 'Básico' },
      features: { empleados: true, nomina: true },
      maxUsuarios: 3,
      maxAlmacenes: 2,
      maxProductos: 500,
      maxClientes: 150,
    });

    const user = await getCurrentUser();
    expect(user).not.toBeNull();
    expect(user!.tenantId).toBe("tenant-X");
    expect(user!.tenantRole).toBe("manager");
    expect(user!.planName).toBe('Básico');
    expect(user!.planLimits).toEqual({
      maxUsuarios: 3,
      maxAlmacenes: 2,
      maxProductos: 500,
      maxClientes: 150,
    });
    // Los permisos efectivos resueltos en contexto deben propagarse al user
    // (prerrequisito del guard requirePermission en server actions, PG-05).
    expect(user!.permissions).toBeInstanceOf(Set);
    expect(user!.permissions!.has('ventas.venta.registrar')).toBe(true);
    expect(mocks.prisma.tenantMembership.findUnique).toHaveBeenCalled();
    expect(mocks.prisma.tenantMembership.findFirst).not.toHaveBeenCalled();
  });

  it("mergea plan.features con featureOverrides cuando existen", async () => {
    setValidBetterAuthSession("u1", "tenant-X");
    setValidJwtCookie({
      userId: "u1",
      email: "u@test.com",
      tenantId: "tenant-X",
      tenantRole: "manager",
    });
    mocks.prisma.userSession.findUnique.mockResolvedValue({
      isActive: true,
      expiresAt: null,
      userId: "u1",
    });
    mocks.prisma.user.findUnique.mockResolvedValue({
      userId: "u1",
      name: "User",
      email: "u@test.com",
      role: "user",
      isActive: true,
    });
    mocks.prisma.tenantMembership.findUnique.mockResolvedValue({
      membershipId: "m1",
      tenantId: "tenant-X",
      userId: "u1",
      tenantRole: "manager",
      isActive: true,
    });
    mocks.prisma.tenantLicense.findFirst.mockResolvedValue({
      plan: {
        nombre: "Básico",
        features: { contabilidad: true, "reportes-financieros": true },
      },
      features: { contabilidad: false },
      featureOverrides: { "reportes-financieros": false },
      maxUsuarios: 3,
      maxAlmacenes: 2,
      maxProductos: 500,
      maxClientes: 150,
    });

    const user = await getCurrentUser();

    expect(user).not.toBeNull();
    expect(user!.planFeatures).toEqual({
      contabilidad: true,
      "reportes-financieros": false,
    });
  });

  it("ignora el tenant persistido si la membresía está inactiva en DB", async () => {
    setValidBetterAuthSession("u1", "tenant-X");
    setValidJwtCookie({
      userId: "u1",
      email: "u@test.com",
      tenantId: "tenant-X",
      tenantRole: "manager",
    });
    mocks.prisma.userSession.findUnique.mockResolvedValue({
      isActive: true,
      expiresAt: null,
      userId: "u1",
    });
    mocks.prisma.user.findUnique.mockResolvedValue({
      userId: "u1",
      name: "User",
      email: "u@test.com",
      role: "user",
      isActive: true,
    });
    mocks.prisma.tenantMembership.findUnique.mockResolvedValue(null);

    const user = await getCurrentUser();
    expect(user).not.toBeNull();
    expect(user!.tenantId).toBeUndefined();
    expect(user!.tenantRole).toBeUndefined();
  });

  it("admin sin tenant activo devuelve user sin tenant", async () => {
    setValidBetterAuthSession("admin1");
    setValidJwtCookie({ userId: "admin1", email: "a@test.com" });
    mocks.prisma.userSession.findUnique.mockResolvedValue({
      isActive: true,
      expiresAt: null,
      userId: "admin1",
    });
    mocks.prisma.user.findUnique.mockResolvedValue({
      userId: "admin1",
      name: "Admin",
      email: "a@test.com",
      role: "admin",
      isActive: true,
    });

    const user = await getCurrentUser();
    expect(user).not.toBeNull();
    expect(user!.role).toBe("admin");
    expect(user!.tenantId).toBeUndefined();
  });

  it("devuelve null si el rol persistido no se puede normalizar", async () => {
    setValidJwtCookie({ userId: "u1", email: "u@test.com" });
    mocks.prisma.userSession.findUnique.mockResolvedValue({
      isActive: true,
      expiresAt: null,
      userId: "u1",
    });
    mocks.prisma.user.findUnique.mockResolvedValue({
      userId: "u1",
      name: "User",
      email: "u@test.com",
      role: "guest",
      isActive: true,
    });

    const user = await getCurrentUser();
    expect(user).toBeNull();
  });

  it("devuelve null si la sesión Better Auth fue revocada", async () => {
    setValidJwtCookie({ userId: "u1", email: "u@test.com" });
    mocks.prisma.session.findUnique.mockResolvedValue(null);
    const user = await getCurrentUser();
    expect(user).toBeNull();
  });
});
