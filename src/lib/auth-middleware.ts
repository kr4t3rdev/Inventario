import { NextRequest, NextResponse } from 'next/server'
import { auth } from '@/lib/better-auth'
import { prismaPlatform as prisma } from './db/platform-prisma'
import { normalizeTenantRole, type TenantRole, type AppUserRole } from './auth/roles'
import { runWithTenantContext, enterTenantContext } from './db/tenant-context'
import { resolveEffectivePlanFeatures } from './plan-features'
import { getDefaultPermissionsForRole } from './auth/permission-registry'
import { getRoutePermissionKey, getMobilePermissionKey } from './auth/route-permissions'
import { hasPermission } from './services/tenant-scope'
import { extractSessionToken } from './auth/session-token'
import { bindVerifiedSession } from './auth/verified-session'
import { activeSessionAccess, isAccountAccessExpired, ONBOARDING_SESSION_TENANT } from './auth/session-scope'

export interface PlanLimits {
  maxUsuarios: number
  maxAlmacenes: number
  maxProductos: number
  maxClientes: number
}

/**
 * @description Resultado de autenticación exitosa.
 * Ahora incluye contexto de tenant cuando está disponible.
 */
export interface AuthenticatedUser {
  userId: string
  name: string
  email: string
  role: AppUserRole
  isActive: boolean
  // Contexto de tenant (opcional — presente si el usuario tiene membresía activa)
  tenantId?: string
  tenantRole?: TenantRole
  planLimits?: PlanLimits
  planFeatures?: Record<string, boolean>
  planName?: string
  // Permisos efectivos del usuario en el tenant (resueltos en autenticación)
  permissions?: ReadonlySet<string>
}

/**
 * @description Resultado de la resolución de contexto de tenant.
 * Incluye los permisos efectivos resueltos (rol custom o defaults del rol fijo).
 */
export interface TenantContext {
  tenantId: string
  tenantRole: TenantRole
  planLimits?: PlanLimits
  planFeatures?: Record<string, boolean>
  planName?: string
  licenseExpiresAt?: Date
  permissions: ReadonlySet<string>
}

/**
 * @description Resuelve el contexto de tenant para un usuario autenticado.
 * Busca membresía activa; si el request incluye x-tenant-id usa ese, sino el primero activo.
 * @param {string} userId - ID del usuario autenticado.
 * @param {string | null} headerTenantId - Tenant solicitado via header (opcional).
 * @returns {Promise<TenantContext | null>}
 */
export async function resolveTenantContext(
  userId: string,
  headerTenantId: string | null,
): Promise<TenantContext | null> {
  try {
    const now = new Date()
    const activeLicense = { activa: true, inicio: { lte: now }, expiracion: { gt: now } }
    const membership = headerTenantId
      ? await prisma.tenantMembership.findUnique({
          where: { tenantId_userId: { tenantId: headerTenantId, userId } },
        })
      : await prisma.tenantMembership.findFirst({
          where: { userId, isActive: true, tenant: { OR: [
            { licencias: { none: {} } },
            { licencias: { some: activeLicense } },
          ] } },
          orderBy: { createdAt: 'asc' },
        });

    if (!membership || !membership.isActive) return null;

    // Obtener límites del plan desde la licencia activa del tenant
    let planLimits: PlanLimits | undefined;
    const license = await prisma.tenantLicense.findFirst({
      where: {
        tenantId: membership.tenantId,
        ...activeLicense,
      },
      include: {
        plan: {
          select: {
            nombre: true,
            features: true,
          },
        },
      },
      orderBy: { inicio: 'desc' },
    });

    // Una empresa sin historial conserva el comportamiento previo; una
    // licencia vencida o revocada no otorga contexto ni permisos de empresa.
    if (!license && await prisma.tenantLicense.findFirst({
      where: { tenantId: membership.tenantId },
      select: { tenantLicenseId: true },
    })) return null

    if (license) {
      planLimits = {
        maxUsuarios: license.maxUsuarios,
        maxAlmacenes: license.maxAlmacenes,
        maxProductos: license.maxProductos,
        maxClientes: license.maxClientes,
      };
    }

    const planFeatures = license
      ? resolveEffectivePlanFeatures({
          planFeatures:
            license.plan?.features && typeof license.plan.features === 'object'
              ? (license.plan.features as Record<string, boolean>)
              : undefined,
          featureOverrides:
            license.featureOverrides && typeof license.featureOverrides === 'object'
              ? (license.featureOverrides as Record<string, boolean>)
              : undefined,
          legacyLicenseFeatures:
            license.features && typeof license.features === 'object'
              ? (license.features as Record<string, boolean>)
              : undefined,
        })
      : undefined;

    const normalizedRole = normalizeTenantRole(membership.tenantRole) ?? 'dependiente';

    // Resolución de permisos efectivos (PG-03): rol custom validado por tenant
    // y estado; si no existe/se invalidó → defaults del rol fijo (fail-safe).
    // Sin customRoleId no se hace ninguna query extra.
    let permissions: ReadonlySet<string>;
    if (membership.customRoleId) {
      const customRole = await prisma.tenantRole.findFirst({
        where: {
          roleId: membership.customRoleId,
          tenantId: membership.tenantId,
          isActive: true,
        },
      });
      const rolePermissions = Array.isArray(customRole?.permissions)
        ? (customRole.permissions as string[])
        : null;
      permissions = rolePermissions
        ? new Set(rolePermissions)
        : getDefaultPermissionsForRole(normalizedRole);
    } else {
      permissions = getDefaultPermissionsForRole(normalizedRole);
    }

    return {
      tenantId: membership.tenantId,
      tenantRole: normalizedRole,
      planLimits,
      planFeatures,
      planName: license?.plan?.nombre,
      licenseExpiresAt: license?.expiracion,
      permissions,
    };
  } catch (error) {
    console.error('[Auth] Error resolviendo contexto tenant:', {
      error: error instanceof Error ? error.message : String(error),
      stack: error instanceof Error ? error.stack?.split('\n').slice(0, 3).join('\n') : undefined,
      userId,
      headerTenantId,
    });
    return null;
  }
}

/**
 * @description Autentica un usuario y verifica su sesión
 * Esta es la ÚNICA función de autenticación en la aplicación
 *
 * @param request - Request de Next.js
 * @param validatePermissions - Opcional: verificar permisos específicos
 * @returns AuthenticatedUser si es exitoso, Response con error si no
 */
export async function authenticateUser(
  request: NextRequest,
  validatePermissions?: { path: string; method: string }
): Promise<{ user: AuthenticatedUser } | Response> {
  const token = extractSessionToken(request)

  if (!token) {
    return NextResponse.json(
      {
        error: 'Token no proporcionado',
        message:
          'Se requiere autenticación para acceder a este recurso',
      },
      { status: 401 }
    )
  }

  try {
    // Better Auth valida la sesión por Bearer; los tokens móviles son opacos, no JWT.
    const authSession = await auth.api.getSession({
      headers: new Headers({ authorization: `Bearer ${token}` }),
    })

    if (!authSession) {
      return NextResponse.json(
        {
          error: 'Sesión no válida',
          message:
            'Su sesión ha sido cerrada o ha expirado. Por favor inicie sesión nuevamente.',
        },
        { status: 401 }
      )
    }

    // Releer sesión persistida para detectar revocación concurrente y el tenant activo.
    const persistedSession = await prisma.session.findUnique({
      where: activeSessionAccess(token),
      select: { id: true, userId: true, activeTenantId: true, expiresAt: true },
    })
    if (!persistedSession || persistedSession.expiresAt <= new Date() ||
      persistedSession.activeTenantId === ONBOARDING_SESSION_TENANT) {
      return NextResponse.json(
        {
          error: 'Sesión no válida',
          message:
            'Su sesión ha sido cerrada o ha expirado. Por favor inicie sesión nuevamente.',
        },
        { status: 401 }
      )
    }

    // 2. Buscar el usuario asociado a la sesión Better Auth.
    const user = await prisma.user.findUnique({
      where: { userId: persistedSession.userId },
      select: {
        userId: true,
        name: true,
        email: true,
        role: true,
        isActive: true,
        expiresAt: true,
      },
    })

    if (!user) {
      return NextResponse.json(
        {
          error: 'Usuario no encontrado',
          message:
            'El usuario asociado al token no existe',
        },
        { status: 401 }
      )
    }

    // 7. Verificar que usuario esté activo
    if (!user.isActive) {
      return NextResponse.json(
        {
          error: 'Usuario inactivo',
          message:
            'Su cuenta está desactivada. Contacte al administrador.',
        },
        { status: 403 }
      )
    }

    if (isAccountAccessExpired(user)) {
      return NextResponse.json({ error: 'La vigencia de la cuenta ha expirado' }, { status: 403 })
    }

    const { expiresAt: _expiresAt, ...identity } = user

    // 3. Resolver el contexto desde el header o el tenant persistido en la sesión.
    const requestedTenantId =
      request.headers.get('x-tenant-id') ?? persistedSession.activeTenantId ?? null
    const tenantContext = await resolveTenantContext(user.userId, requestedTenantId)

    if (requestedTenantId && !tenantContext) {
      return NextResponse.json(
        {
          error: 'Contexto de tenant inválido',
          message:
            'El tenant solicitado no existe, no está activo o no pertenece a tu usuario.',
        },
        { status: 403 }
      )
    }

    const authenticatedUser: AuthenticatedUser = {
      ...identity,
      ...(tenantContext && {
        tenantId: tenantContext.tenantId,
        tenantRole: tenantContext.tenantRole,
        planLimits: tenantContext.planLimits,
        planFeatures: tenantContext.planFeatures,
        planName: tenantContext.planName,
        permissions: tenantContext.permissions,
      }),
    } as AuthenticatedUser

    // 10. Verificar permisos.
    // Con contexto tenant: el route-map decide (clave → hasPermission). Sin
    // contexto tenant: solo admin de plataforma (fail-closed). La allowlist
    // legacy (TENANT_PERMISSIONS) quedó retirada (PG-05 T6).
    if (validatePermissions) {
      let permissionError: Response | NextResponse | null = null

      if (tenantContext) {
        const { path, method } = validatePermissions
        const routeKey = getRoutePermissionKey(path, method)
        const denied = NextResponse.json(
          {
            error: 'Permiso denegado',
            message: 'No tienes permisos para acceder a este recurso',
          },
          { status: 403 },
        )
        if (!routeKey) {
          // Ruta no mapeada: fail-closed (ya no hay allowlist de respaldo).
          console.warn('[UNMAPPED_ROUTE]', `${method} ${path}`)
          permissionError = denied
        } else if (!hasPermission(authenticatedUser, routeKey)) {
          permissionError = denied
        }
      } else if (user.role !== 'admin') {
        permissionError = NextResponse.json(
          {
            error: 'Permiso denegado',
            message: 'Solo el administrador global puede acceder a este recurso',
          },
          { status: 403 },
        )
      }

      if (permissionError) {
        return permissionError
      }
    }

    // 10.b. Control de rol para el API mobile (PG-05): las rutas mobile llaman
    // authenticateUser sin validatePermissions; se aplica el permiso de grupo
    // mapeado. Rutas exentas (auth/admin plataforma) devuelven null.
    if (!validatePermissions && authenticatedUser.tenantId) {
      const mobilePath = new URL(request.url).pathname
      const mobileKey = getMobilePermissionKey(mobilePath, request.method)
      if (mobileKey === '__mobile_method_not_allowed__') {
        return NextResponse.json(
          { error: 'Método no permitido', message: 'Este recurso mobile solo admite lectura' },
          { status: 405 },
        )
      }
      if (
        mobileKey &&
        user.role !== 'admin' &&
        !hasPermission(authenticatedUser, mobileKey)
      ) {
        return NextResponse.json(
          {
            error: 'Permiso denegado',
            message: 'No tienes permisos para acceder a este recurso',
          },
          { status: 403 },
        )
      }
    }

    // 10. Fijar el contexto tenant de la cadena async actual (AS-02): los
    // handlers que llaman a authenticateUser directamente quedan escopados.
    // Los wrappers withAuth* además envuelven el handler con run (doble capa).
    if (authenticatedUser.tenantId) {
      enterTenantContext(authenticatedUser.tenantId)
    }

    return { user: bindVerifiedSession(authenticatedUser, persistedSession.id) }
  } catch (error) {
    console.error('[Auth] Error de autenticación:', error)
    return NextResponse.json(
      {
        error: 'Error interno del servidor',
        message:
          'Ocurrió un error al verificar tu autenticación',
      },
      { status: 500 }
    )
  }
}

/**
 * @description Ejecuta el handler con el contexto tenant fijado (AS-02).
 * @param handler - Handler de ruta autenticado.
 * @param request - Request de Next.js.
 * @param context - Contexto de ruta.
 * @param user - Usuario autenticado.
 */
function runHandlerWithTenant(
  handler: (
    request: NextRequest,
    context: any,
    user: AuthenticatedUser
  ) => Promise<Response>,
  request: NextRequest,
  context: any,
  user: AuthenticatedUser
): Promise<Response> {
  if (user.tenantId) {
    return runWithTenantContext(user.tenantId, () => handler(request, context, user))
  }
  return handler(request, context, user)
}

/**
 * @description Wrapper para rutas GET protegidas
 */
export function withAuthGet(
  handler: (
    request: NextRequest,
    context: any,
    user: AuthenticatedUser
  ) => Promise<Response>
) {
  return async (request: NextRequest, context: any) => {
    const result = await authenticateUser(request)

    if ('status' in result) {
      return result as Response
    }

    return runHandlerWithTenant(handler, request, context, result.user)
  }
}

/**
 * @description Wrapper para rutas POST protegidas
 */
export function withAuthPost(
  handler: (
    request: NextRequest,
    context: any,
    user: AuthenticatedUser
  ) => Promise<Response>
) {
  return async (request: NextRequest, context: any) => {
    const result = await authenticateUser(request)

    if ('status' in result) {
      return result as Response
    }

    return runHandlerWithTenant(handler, request, context, result.user)
  }
}

/**
 * @description Wrapper genérico que deduce permisos de URL y método
 */
export function withAuth(
  handler: (
    request: NextRequest,
    context: any,
    user: AuthenticatedUser
  ) => Promise<Response>
) {
  return async (request: NextRequest, context: any) => {
    const url = new URL(request.url)
    const method = request.method
    const path = url.pathname

    const result = await authenticateUser(request, { path, method })

    if ('status' in result) {
      return result as Response
    }

    return runHandlerWithTenant(handler, request, context, result.user)
  }
}
