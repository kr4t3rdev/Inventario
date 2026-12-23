/**
 * @description Obtiene el usuario autenticado actual desde el contexto del servidor
 * para usar dentro de Server Actions y Server Components.
 *
 * A diferencia de authenticateUser() en auth-middleware.ts que usa NextRequest,
 * esta función usa cookies() y headers() de next/headers que están disponibles
 * en Server Actions de Next.js 15+.
 *
 * Estrategia de extracción del token:
 * 1. Cookie 'auth_token' (principal — se seteará durante el login)
 * 2. Header Authorization: Bearer <token> (fallback para transición)
 *
 * @returns {Promise<AuthenticatedUser | null>} Usuario autenticado o null si no hay sesión válida
 */
import { cookies, headers } from 'next/headers';
import { auth } from '@/lib/better-auth';
import { normalizeUserRole } from '@/lib/auth/roles';
import { prismaPlatform } from '@/lib/db/platform-prisma';
import { resolveTenantContext } from '@/lib/auth-middleware';
import { activeSessionAccess, isAccountAccessExpired, ONBOARDING_SESSION_TENANT } from '@/lib/auth/session-scope';
import { bindVerifiedSession } from '@/lib/auth/verified-session';
import type { AuthenticatedUser } from '@/lib/auth-middleware';

/**
 * @description Extrae el token opaco de sesión desde cookies o headers.
 *
 * Prioridad:
 * 1. Cookie 'auth_token' — para Server Actions (el browser envía cookies automáticamente)
 * 2. Header Authorization — para compatibilidad con API routes durante la transición
 *
 * @returns {Promise<string | null>} Token de sesión o null si no se encuentra
 */
export async function getCurrentSessionToken(): Promise<string | null> {
  // 1. Intentar desde cookie (principal para Server Actions)
  const cookieStore = await cookies();
  const cookieToken = cookieStore.get('auth_token')?.value;
  if (cookieToken) return cookieToken;

  // 2. Fallback: header Authorization (transición desde API routes)
  try {
    const headersList = await headers();
    const authorization = headersList.get('authorization');
    if (authorization?.startsWith('Bearer ')) {
      const token = authorization.replace('Bearer ', '').trim();
      if (token) return token;
    }
  } catch {
    // headers() puede lanzar si se llama fuera del contexto de request
    // (ej. durante build time). Ignoramos silenciosamente.
  }

  return null;
}

/**
 * @description Obtiene el usuario autenticado actual.
 *
 * Verifica:
 * 1. Token de sesión presente y válido
 * 2. Sesión activa en base de datos y no expirada
 * 3. Usuario existe y está activo
 * 4. Contexto de tenant (membresía activa)
 *
 * @returns {Promise<AuthenticatedUser | null>}
 */
export async function getCurrentUser(): Promise<AuthenticatedUser | null> {
  const token = await getCurrentSessionToken();
  if (!token) return null;

  try {
    const authSession = await auth.api.getSession({
      headers: new Headers({ authorization: `Bearer ${token}` }),
    });
    if (!authSession) return null;

    // Confirmar revocación y tenant actual contra la autoridad persistida.
    const session = await prismaPlatform.session.findUnique({
      where: activeSessionAccess(token),
      select: { id: true, userId: true, activeTenantId: true, expiresAt: true },
    });
    if (!session || session.expiresAt <= new Date() || session.activeTenantId === ONBOARDING_SESSION_TENANT) return null;

    const user = await prismaPlatform.user.findUnique({
      where: { userId: session.userId },
      select: {
        userId: true,
        name: true,
        email: true,
        role: true,
        isActive: true,
        expiresAt: true,
      },
    });
    if (!user || !user.isActive || isAccountAccessExpired(user)) return null;

    const normalizedRole = normalizeUserRole(user.role);
    if (!normalizedRole) {
      console.error('[getCurrentUser] Invalid user role found in database:', {
        userId: user.userId,
        role: user.role,
      });
      return null;
    }

    const tenantContext = await resolveTenantContext(
      user.userId,
      session.activeTenantId ?? null,
    );

    return bindVerifiedSession<AuthenticatedUser>({
      userId: user.userId,
      name: user.name,
      email: user.email,
      role: normalizedRole,
      isActive: user.isActive,
      ...(tenantContext && {
        tenantId: tenantContext.tenantId,
        tenantRole: tenantContext.tenantRole,
        planLimits: tenantContext.planLimits,
        planFeatures: tenantContext.planFeatures,
        planName: tenantContext.planName,
        permissions: tenantContext.permissions,
      }),
    }, session.id);
  } catch (error) {
    console.error('[getCurrentUser] Error verificando autenticación:', error);
    return null;
  }
}
