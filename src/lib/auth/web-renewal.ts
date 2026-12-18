import { createHash } from 'node:crypto';
import { NextResponse, type NextRequest } from 'next/server';
import type { AuthTokens } from '@/features/auth/types';
import { ActionError } from '@/lib/server-actions/types';

const pending = new Map<string, Promise<AuthTokens>>();

/**
 * @description Comparte solo renovaciones en curso. PostgreSQL arbitra entre procesos.
 * @param {string} refreshToken - Cookie HttpOnly del navegador.
 * @returns {Promise<AuthTokens>} Credenciales rotadas para esta solicitud.
 */
function renew(refreshToken: string): Promise<AuthTokens> {
  const key = createHash('sha256').update(refreshToken).digest('hex');
  const existing = pending.get(key);
  if (existing) return existing;
  const operation = import('@/features/auth/services/auth-service')
    .then(({ AuthService }) => AuthService.refresh({ refreshToken }))
    .finally(() => pending.delete(key));
  pending.set(key, operation);
  return operation;
}

/**
 * @description Recupera el acceso antes de ejecutar una petición web, sin repetir mutaciones.
 * @param {NextRequest} request - Petición con cookies de sesión.
 * @returns {Promise<NextResponse | null>} Respuesta con cookies renovadas o flujo normal.
 */
export async function recoverWebSession(request: NextRequest): Promise<NextResponse | null> {
  const path = request.nextUrl.pathname;
  const refreshToken = request.cookies.get('refreshToken')?.value;
  if (!refreshToken || request.headers.has('authorization')
    || path.startsWith('/api/mobile/') || (path.startsWith('/api/auth/') &&
      !['/api/auth/me', '/api/auth/tenants'].includes(path))
    || path === '/login' || path === '/register') return null;

  const origin = request.headers.get('origin');
  if (origin && origin !== request.nextUrl.origin) return null;
  try {
    // Una cookie emitida antes de la migración aún puede durar 30 días.
    const access = request.cookies.get('auth_token')?.value;
    if (access) {
      const { AuthService } = await import('@/features/auth/services/auth-service');
      if (!await AuthService.needsRenewal(access, refreshToken)) return null;
    }
    const tokens = await renew(refreshToken);
    request.cookies.set('auth_token', tokens.accessToken);
    request.cookies.set('refreshToken', tokens.refreshToken);
    if (path === '/busy/invoice/print') request.headers.set('x-print-route', 'true');
    const response = NextResponse.next({ request: { headers: request.headers } });
    const options = {
      path: '/', secure: process.env.NODE_ENV === 'production', httpOnly: true, sameSite: 'lax',
    } as const;
    response.cookies.set('auth_token', tokens.accessToken, {
      ...options, maxAge: tokens.accessTokenMaxAge,
    });
    response.cookies.set('refreshToken', tokens.refreshToken, {
      ...options, maxAge: tokens.refreshTokenMaxAge,
    });
    response.headers.set('Cache-Control', 'private, no-store');
    return response;
  } catch (error) {
    // No emitir Set-Cookie en la petición perdedora: otra pestaña puede haber renovado.
    if (error instanceof ActionError) return null;
    return NextResponse.json({ error: 'No se pudo renovar la sesión' }, { status: 503 });
  }
}
