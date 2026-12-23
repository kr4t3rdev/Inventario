import { isAPIError } from 'better-auth/api';
import { withCredentialLock } from '@/features/auth/services/credential-lock';
import { z } from 'zod';
import { createTransactionalAuth } from '@/lib/better-auth';
import {
  createMobileSessionBridge,
  hashMobileRefreshToken,
} from '@/features/auth/services/mobile-session-bridge';
import { prisma } from '@/lib/prisma';
import { prismaPlatform } from '@/lib/db/platform-prisma';
import { ActionError } from '@/lib/server-actions';
import { resolveTenantContext } from '@/lib/auth-middleware';
import type { AuthenticatedUser } from '@/lib/auth-middleware';
import { signOnboardingToken } from '@/lib/auth/onboarding';
import { getVerifiedSessionId } from '@/lib/auth/verified-session';
import { activeSessionAccess, isAccountAccessExpired, ONBOARDING_SESSION_TENANT } from '@/lib/auth/session-scope';
import type {
  AuthClientContext,
  AuthServiceLoginResult,
  AuthServiceUser,
  AuthTokens,
  TenantEntry,
} from '@/features/auth/types';

const MAX_LOGIN_ATTEMPTS = 5;
const LOCK_TIME_MINUTES = 15;
const ONBOARDING_MID_FLOW = new Set([
  'pending_email_verification',
  'selecting_user_type',
  'selecting_tenant',
  'awaiting_manager_approval',
  'awaiting_global_approval',
  'awaiting_sales_agent_approval',
]);

const mobileSessionBridge = createMobileSessionBridge({
  findUnique: (args) => prismaPlatform.session.findUnique(args),
  updateMany: (args) => prismaPlatform.session.updateMany(args),
});

const loginSchema = z.object({
  email: z.string().email('Email inválido'),
  password: z.string().min(1, 'Contraseña requerida'),
});

interface LoginArgs {
  input: z.infer<typeof loginSchema>;
  client?: AuthClientContext;
}

interface RefreshArgs {
  refreshToken: string;
  browserRecovery?: boolean;
  client?: AuthClientContext;
}

interface SwitchTenantArgs {
  tenantId: string;
  user: AuthenticatedUser;
  sessionToken: string;
}

interface LogoutArgs {
  user: AuthenticatedUser;
  sessionToken: string;
}

function isMidOnboarding(onboardingStatus: string | null): boolean {
  if (!onboardingStatus) return false;
  return ONBOARDING_MID_FLOW.has(onboardingStatus);
}

async function updateUserAuthFields(
  userId: string,
  data: {
    loginAttempts?: number;
    lastFailedLogin?: Date | null;
    lockedUntil?: Date | null;
    expiresAt?: Date | null;
    isActive?: boolean;
  },
): Promise<void> {
  await prisma.user.updateMany({
    where: { userId },
    data,
  });
}

function toPublicUser(
  user: {
    userId: string;
    name: string;
    email: string;
    role: string;
    isActive: boolean;
    expiresAt?: Date | null;
    lockedUntil?: Date | null;
    loginAttempts?: number | null;
    onboardingStatus?: string | null;
  },
  tenantContext: Awaited<ReturnType<typeof resolveTenantContext>>,
): AuthServiceUser {
  return {
    userId: user.userId,
    name: user.name,
    email: user.email,
    role: user.role,
    isActive: user.isActive,
    expiresAt: user.expiresAt ?? null,
    lockedUntil: user.lockedUntil ?? null,
    loginAttempts: user.loginAttempts ?? 0,
    onboardingStatus: user.onboardingStatus ?? null,
    ...(tenantContext && {
      tenantId: tenantContext.tenantId,
      tenantRole: tenantContext.tenantRole,
      planFeatures: tenantContext.planFeatures,
      planName: tenantContext.planName,
      permissions: [...tenantContext.permissions],
    }),
  };
}

async function notifyAdminsAboutFailedLogin(user: { name: string; email: string }, attempts: number, shouldLock: boolean) {
  if (attempts < 3) return;

  const admins = await prisma.user.findMany({
    where: { role: 'admin', isActive: true },
    select: { userId: true },
  });

  for (const admin of admins) {
    await prisma.notification.create({
      data: {
        userId: admin.userId,
        title: shouldLock
          ? 'Usuario bloqueado por intentos fallidos'
          : 'Alerta: Múltiples intentos fallidos',
        message: shouldLock
          ? `El usuario ${user.name} (${user.email}) ha sido bloqueado tras ${MAX_LOGIN_ATTEMPTS} intentos fallidos.`
          : `El usuario ${user.name} (${user.email}) ha realizado ${attempts} intentos fallidos de inicio de sesión.`,
        link: '/admin/usuarios',
        type: shouldLock ? 'error' : 'warning',
        prioridad: 'alta',
      },
    });
  }
}

export const AuthService = {
  /**
   * @description Authenticates a user and returns tokens without touching cookies.
   * @param {LoginArgs} args - Login input and optional client context.
   * @returns {Promise<AuthServiceLoginResult>} Authenticated user and tokens.
   */
  async login({ input, client = {} }: LoginArgs): Promise<AuthServiceLoginResult> {
    const parsed = loginSchema.parse(input);

    const initialUser = await prisma.user.findUnique({
      where: { email: parsed.email },
      select: {
        userId: true,
        name: true,
        email: true,
        role: true,
        isActive: true,
        expiresAt: true,
        lockedUntil: true,
        loginAttempts: true,
        onboardingStatus: true,
      },
    });

    if (!initialUser) {
      throw new ActionError('Credenciales inválidas', 'INVALID_CREDENTIALS');
    }

    return withCredentialLock(initialUser.userId, async (tx) => {
    const user = await prisma.user.findUnique({
      where: { userId: initialUser.userId },
      select: { userId: true, name: true, email: true, role: true, isActive: true,
        expiresAt: true, lockedUntil: true, loginAttempts: true, onboardingStatus: true, password: true },
    });
    if (!user) throw new ActionError('Credenciales inválidas', 'INVALID_CREDENTIALS');

    const rawMidOnboarding =
      user.role !== 'admin' && isMidOnboarding(user.onboardingStatus);
    let midOnboarding = rawMidOnboarding;

    // Self-heal: un worker aprobado (membership activa) no debe quedar atrapado
    // en onboarding aunque su onboardingStatus esté desactualizado (p. ej. si fue
    // activado por updateTenantUserAction o por la API legacy de memberships).
    if (rawMidOnboarding) {
      const activeMembership = await prisma.tenantMembership.findFirst({
        where: { userId: user.userId, isActive: true },
        select: { membershipId: true },
      });
      if (activeMembership) {
        midOnboarding = false;
        await prisma.user.updateMany({
          where: { userId: user.userId, onboardingStatus: { not: null } },
          data: { onboardingStatus: null },
        });
        user.onboardingStatus = null;
      }
    }

    if (!midOnboarding && user.isActive === false) {
      throw new ActionError(
        'Su usuario está inactivo, por favor contacte con el administrador.',
        'USER_INACTIVE',
      );
    }

    if (
      !midOnboarding &&
      user.expiresAt &&
      new Date(user.expiresAt) <= new Date() &&
      user.role !== 'admin'
    ) {
      throw new ActionError('Licencia expirada o no válida', 'LICENSE_EXPIRED');
    }

    if (user.lockedUntil && new Date(user.lockedUntil) > new Date()) {
      const remainingMinutes = Math.ceil(
        (new Date(user.lockedUntil).getTime() - Date.now()) / (1000 * 60),
      );
      throw new ActionError(
        `Cuenta bloqueada. Intente nuevamente en ${remainingMinutes} minutos.`,
        'ACCOUNT_LOCKED',
      );
    }

    let signInHeaders: Headers | undefined;
    if (client.ipAddress || client.userAgent) {
      signInHeaders = new Headers();
      if (client.ipAddress) signInHeaders.set('x-forwarded-for', client.ipAddress);
      if (client.userAgent) signInHeaders.set('user-agent', client.userAgent);
    }

    let authSession;
    try {
      authSession = await createTransactionalAuth(tx).api.signInEmail({
        body: { email: parsed.email, password: parsed.password },
        headers: signInHeaders,
      });
    } catch (error) {
      if (!isAPIError(error) || error.body?.code !== 'INVALID_EMAIL_OR_PASSWORD') {
        throw error;
      }

      if (user.password === null) {
        throw new ActionError('Credenciales inválidas', 'INVALID_CREDENTIALS');
      }
      const newAttempts = (user.loginAttempts || 0) + 1;
      const shouldLock = newAttempts >= MAX_LOGIN_ATTEMPTS;
      await updateUserAuthFields(user.userId, {
        loginAttempts: newAttempts,
        lastFailedLogin: new Date(),
        lockedUntil: shouldLock
          ? new Date(Date.now() + LOCK_TIME_MINUTES * 60 * 1000)
          : null,
      });
      await notifyAdminsAboutFailedLogin(user, newAttempts, shouldLock);

      const remainingAttempts = MAX_LOGIN_ATTEMPTS - newAttempts;
      const message = remainingAttempts > 0
        ? `Credenciales inválidas. ${remainingAttempts} intentos restantes.`
        : `Cuenta bloqueada por ${LOCK_TIME_MINUTES} minutos debido a múltiples intentos fallidos.`;
      throw new ActionError(
        message,
        shouldLock ? 'ACCOUNT_LOCKED' : 'INVALID_CREDENTIALS',
      );
    }

    try {
      await tx.user.updateMany({
        where: { userId: user.userId },
        data: { loginAttempts: 0, lockedUntil: null, lastFailedLogin: null },
      });

      let tenantContext: Awaited<ReturnType<typeof resolveTenantContext>> = null;
      if (!midOnboarding) {
        if (user.role === 'salesAgent' && client.tenantId) {
          throw new ActionError(
            'Los Gestores de Ventas no pueden usar contexto de empresa.',
            'FORBIDDEN',
          );
        }
        if (user.role !== 'salesAgent') {
          tenantContext = await resolveTenantContext(user.userId, client.tenantId ?? null);
        }

        if (!tenantContext && client.tenantId) {
          throw new ActionError(
            'El tenant solicitado no existe, no está activo o no pertenece a tu usuario.',
            'FORBIDDEN',
          );
        } else if (!tenantContext && user.role !== 'admin' && user.role !== 'salesAgent') {
          throw new ActionError('No tienes una empresa activa para iniciar sesión.', 'NO_TENANT');
        }
      }

      const transactionBridge = createMobileSessionBridge({
        findUnique: (args) => tx.session.findUnique(args),
        updateMany: (args) => tx.session.updateMany(args),
      });
      const pair = await transactionBridge.issue(
        authSession.token,
        midOnboarding ? ONBOARDING_SESSION_TENANT : (tenantContext?.tenantId ?? null),
      );
      await tx.userActivityLog.create({
        data: {
          userId: user.userId,
          action: 'login',
          details: JSON.stringify({ timestamp: new Date().toISOString() }),
          performedBy: user.userId,
          ipAddress: client.ipAddress ?? undefined,
          userAgent: client.userAgent ?? undefined,
        },
      });

      return {
        user: toPublicUser(user, tenantContext),
        tokens: {
          accessToken: pair.accessToken.token,
          refreshToken: pair.refreshToken.token,
          accessTokenMaxAge: pair.accessToken.expiresInSeconds,
          refreshTokenMaxAge: pair.refreshToken.expiresInSeconds,
        },
        redirectTo: midOnboarding
          ? '/onboarding'
          : user.role === 'admin'
            ? '/admin'
            : user.role === 'salesAgent'
              ? '/sales-agent/referidos'
              : '/busy/dashboard',
        onboardingToken: midOnboarding
          ? signOnboardingToken(
              { userId: user.userId, email: user.email, purpose: 'onboarding' },
              '48h',
            )
          : undefined,
      };
    } catch (error) {
      try {
        await tx.session.deleteMany({ where: { token: authSession.token } });
      } catch (cleanupError) {
        console.error('[Auth] Failed to clean up rejected Better Auth session:', cleanupError);
      }
      throw error;
    }
    });
  },

  /**
   * @description Detecta cookies antiguas o desfasadas sin mezclar sesiones.
   * @param {string} token - Acceso del navegador.
   * @param {string} refreshToken - Renovación vinculada.
   * @returns {Promise<boolean>} Indica si el acceso ha caducado.
   */
  async needsRenewal(token: string, refreshToken: string): Promise<boolean> {
    const session = await prismaPlatform.session.findUnique({
      where: { token, mobileRefreshTokenHash: hashMobileRefreshToken(refreshToken) },
      select: { accessExpiresAt: true },
    });
    return !!session && (!session.accessExpiresAt || session.accessExpiresAt <= new Date());
  },

  /**
   * @description Revoca la sesión del navegador aunque haya caducado el acceso.
   * @param {string} refreshToken - Credencial de renovación de la cookie HttpOnly.
   * @returns {Promise<boolean>} Indica si se identificó y revocó la sesión.
   */
  async revokeRefresh(refreshToken: string): Promise<boolean> {
    const session = await prismaPlatform.session.findUnique({
      where: { mobileRefreshTokenHash: hashMobileRefreshToken(refreshToken) },
      select: { id: true, userId: true },
    });
    if (!session) return false;
    await prismaPlatform.session.deleteMany({
      where: { id: session.id, userId: session.userId },
    });
    return true;
  },

  /**
   * @description Refreshes auth tokens from an explicit refresh token.
   * @param {RefreshArgs} args - Refresh token and optional client context.
   * @returns {Promise<AuthTokens>} New token pair.
   */
  async refresh({ refreshToken, client = {}, browserRecovery = false }: RefreshArgs): Promise<AuthTokens> {
    if (!refreshToken) {
      throw new ActionError('Sesión expirada', 'SESSION_EXPIRED');
    }

    const now = new Date();
    const session = await prismaPlatform.session.findFirst({
      where: { mobileRefreshTokenHash: hashMobileRefreshToken(refreshToken) },
      select: { id: true, userId: true, activeTenantId: true, expiresAt: true, refreshExpiresAt: true },
    });
    if (!session?.refreshExpiresAt || session.refreshExpiresAt <= now ||
      session.expiresAt <= now || session.activeTenantId === ONBOARDING_SESSION_TENANT) {
      throw new ActionError('Sesión expirada', 'SESSION_EXPIRED');
    }

    const user = await prismaPlatform.user.findUnique({
      where: { userId: session.userId },
      select: { userId: true, isActive: true, expiresAt: true, role: true },
    });
    if (!user || !user.isActive) {
      await prismaPlatform.session.deleteMany({ where: { id: session.id } });
      throw new ActionError('Usuario inactivo', 'USER_INACTIVE');
    }

    if (isAccountAccessExpired(user, now)) {
      throw new ActionError('La vigencia de la cuenta ha expirado', 'USER_INACTIVE');
    }

    const requestedTenantId = client.tenantId ?? session.activeTenantId;
    const tenantContext = await resolveTenantContext(user.userId, requestedTenantId ?? null);
    if (requestedTenantId && !tenantContext) {
      throw new ActionError(
        'El tenant solicitado no existe, no está activo o no pertenece a tu usuario.',
        'FORBIDDEN',
      );
    }

    let pair;
    try {
      pair = await mobileSessionBridge.refresh(refreshToken, tenantContext?.tenantId ?? null);
    } catch (error) {
      if (error instanceof Error && error.message === 'El token de actualización no es válido') {
        throw browserRecovery
          ? new ActionError('La sesión ya cambió', 'SESSION_RENEWAL_RACE')
          : new ActionError('Sesión expirada', 'SESSION_EXPIRED');
      }
      throw error;
    }

    return {
      accessToken: pair.accessToken.token,
      refreshToken: pair.refreshToken.token,
      accessTokenMaxAge: pair.accessToken.expiresInSeconds,
      refreshTokenMaxAge: pair.refreshToken.expiresInSeconds,
    };
  },

  /**
   * @description Revokes the session that authenticated the current request.
   * Other Better Auth sessions for the same user remain active; administrative
   * revocation continues to use the global session-revocation service.
   * @param {LogoutArgs} args - Authenticated user and the presented session token.
   * @returns {Promise<{ success: true }>} Logout result.
   */
  async logout({ user }: LogoutArgs): Promise<{ success: true }> {
    const sessionId = getVerifiedSessionId(user);
    if (!sessionId) throw new ActionError('Sesión no verificada', 'SESSION_EXPIRED');
    await prismaPlatform.session.deleteMany({
      where: { id: sessionId, userId: user.userId },
    });
    // Invalidate legacy JWTs before any rollback can re-enable their verifier.
    await prisma.userSession.updateMany({
      where: { userId: user.userId, isActive: true },
      data: { isActive: false },
    });

    await prisma.userActivityLog.create({
      data: {
        userId: user.userId,
        action: 'logout',
        details: JSON.stringify({ timestamp: new Date().toISOString() }),
        performedBy: user.userId,
      },
    });

    return { success: true };
  },

  /**
   * @description Returns the current user profile enriched with tenant context.
   * @param {AuthenticatedUser} user - Authenticated user context.
   * @returns {Promise<{ user: Record<string, unknown> }>} Current user payload.
   */
  async me(user: AuthenticatedUser): Promise<{ user: Record<string, unknown> }> {
    const dbUser = await prisma.user.findUnique({
      where: { userId: user.userId },
      select: {
        userId: true,
        name: true,
        email: true,
        role: true,
        isActive: true,
      },
    });

    if (!dbUser) {
      throw new ActionError('Usuario no encontrado', 'NOT_FOUND');
    }

    return {
      user: {
        ...dbUser,
        tenantId: user.tenantId,
        tenantRole: user.tenantRole,
        planFeatures: user.planFeatures,
        planName: user.planName,
        ...(user.permissions ? { permissions: [...user.permissions] } : {}),
      },
    };
  },

  /**
   * @description Lists active tenants for the current user.
   * @param {AuthenticatedUser} user - Authenticated user context.
   * @returns {Promise<Array<Record<string, unknown>>>} Tenant memberships.
   */
  async listTenants(user: AuthenticatedUser): Promise<TenantEntry[]> {
    const memberships = await prisma.tenantMembership.findMany({
      where: { userId: user.userId, isActive: true },
      include: {
        tenant: { select: { tenantId: true, nombre: true, slug: true } },
      },
      orderBy: { createdAt: 'asc' },
    });

    return memberships.map((membership) => ({
      tenantId: membership.tenantId,
      nombre: membership.tenant.nombre,
      slug: membership.tenant.slug,
      tenantRole: membership.tenantRole,
      isCurrent: membership.tenantId === user.tenantId,
    }));
  },

  /**
   * @description Switches active tenant and returns a fresh token pair.
   * @param {SwitchTenantArgs} args - Tenant switch input.
   * @returns {Promise<{ tenantId: string; tenantRole: string; tokens: AuthTokens }>} Switch result.
   */
  async switchTenant({ tenantId, user, sessionToken }: SwitchTenantArgs) {
    const membership = await prismaPlatform.tenantMembership.findUnique({
      where: { tenantId_userId: { tenantId, userId: user.userId } },
    });

    if (!membership || !membership.isActive) {
      throw new ActionError('No tienes acceso a esta empresa', 'FORBIDDEN');
    }

    const tenantContext = await resolveTenantContext(user.userId, tenantId);
    if (!tenantContext) {
      throw new ActionError('El tenant ya no está activo para tu usuario', 'FORBIDDEN');
    }

    const currentSession = await prismaPlatform.session.findUnique({
      where: { ...activeSessionAccess(sessionToken), userId: user.userId },
      select: { id: true, userId: true, expiresAt: true, activeTenantId: true },
    });
    if (
      !currentSession ||
      currentSession.activeTenantId === ONBOARDING_SESSION_TENANT ||
      currentSession.userId !== user.userId ||
      currentSession.expiresAt <= new Date()
    ) {
      throw new ActionError('Sesión expirada', 'SESSION_EXPIRED');
    }

    let pair;
    try {
      pair = await mobileSessionBridge.rotateAccess(sessionToken, tenantContext.tenantId);
    } catch (error) {
      if (error instanceof Error && error.message === 'La sesión de autenticación no es válida') {
        throw new ActionError('Sesión expirada', 'SESSION_EXPIRED');
      }
      throw error;
    }
    const tokens: AuthTokens = {
      accessToken: pair.accessToken.token,
      refreshToken: pair.refreshToken.token,
      accessTokenMaxAge: pair.accessToken.expiresInSeconds,
      refreshTokenMaxAge: pair.refreshToken.expiresInSeconds,
    };

    return {
      tenantId: tenantContext.tenantId,
      tenantRole: tenantContext.tenantRole,
      tokens,
    };
  },
};
