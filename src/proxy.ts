import { NextResponse } from 'next/server'
import type { NextRequest } from 'next/server'
import { recoverWebSession } from '@/lib/auth/web-renewal';

/**
 * @description Proxy de Next.js que maneja la protección de rutas.
 * La lógica pesada de autenticación (JWT + sesión + usuario) está delegada
 * a los wrappers `withAuth*` en cada route handler.
 * Este nivel solo hace verificación de presencia del token.
 * @param {NextRequest} request - Request entrante de Next.js
 * @returns {Promise<NextResponse>} Respuesta que permite o bloquea el acceso
 */
export async function proxy(request: NextRequest) {
  const url = new URL(request.url)
  const path = url.pathname
  const method = request.method
  if (process.env.NODE_ENV === 'development') {
    console.log('[Proxy]', method, path)
  }

  // Rutas públicas que no requieren token
  const publicPathsExact = [
    '/api/auth/login',
    '/api/auth/register',
    '/api/auth/verify-email',
    '/api/auth/onboarding/me',
    '/api/auth/onboarding/type',
    '/api/auth/onboarding/tenant',
    '/api/auth/onboarding/resend-verification',
    '/api/auth/logout',
    '/api/auth/me',
    '/api/auth/refresh',
    '/api/auth/google/authorize',
    '/api/auth/google/callback',
    '/api/health',
    '/api/licencias/validar',
    '/api/mobile/v1/auth/login',
    '/api/mobile/v1/auth/refresh',
    // Reporte de errores de render del navegador: debe funcionar sin sesión
    // (un fallo puede ocurrir en /login o tras expirar el token). El endpoint
    // aplica su propio rate limit por IP y no acepta datos sensibles.
    '/api/errors',
  ]

  const publicPathsPrefix = [
    '/_next',
    '/favicon',
    '/public',
  ]

  const publicGetOnly = [
    '/api/planes',
  ]

  const isExactPublic = publicPathsExact.some(p => path === p || path.startsWith(p + '/'))
  const isPrefixPublic = publicPathsPrefix.some(p => path.startsWith(p))
  const isGetPublic = publicGetOnly.includes(path) && method === 'GET'

  if (path === '/api/auth/me' || !(isExactPublic || isPrefixPublic || isGetPublic)) {
    const renewed = await recoverWebSession(request);
    if (renewed) return renewed;
  }

  // Marcar rutas de impresión para que el layout oculte el SiteHeader
  if (path === '/busy/invoice/print') {
    const requestHeaders = new Headers(request.headers)
    requestHeaders.set('x-print-route', 'true')
    return NextResponse.next({ request: { headers: requestHeaders } })
  }

  if (isExactPublic || isPrefixPublic || isGetPublic) {
    return NextResponse.next()
  }

  // Rutas API protegidas: verificar presencia del token (Bearer o cookie)
  // La validación completa (JWT + sesión + permisos) la hacen los wrappers withAuth*
  if (path.startsWith('/api')) {
    const authorization = request.headers.get('authorization')
    const hasBearer = authorization && authorization.startsWith('Bearer ')
    const hasCookieToken = request.cookies.get('auth_token')?.value

    if (!hasBearer && !hasCookieToken) {
      return NextResponse.json(
        {
          error: 'Token no proporcionado',
          message: 'Se requiere autenticación para acceder a este recurso',
        },
        { status: 401 }
      )
    }
  }

  return NextResponse.next()
}

export const config = {
  matcher: [
    '/busy/:path*',
    '/admin/:path*',
    '/sales-agent/:path*',
    '/login',
    '/register',
    '/api/:path*',
  ],
}
