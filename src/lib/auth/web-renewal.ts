import { createHash } from 'node:crypto';
import { NextResponse, type NextRequest } from 'next/server';
import type { AuthTokens } from '@/features/auth/types';
import { ActionError } from '@/lib/server-actions/types';

const pending = new Map<string, Promise<AuthTokens | null>>();

/** Comparte comprobación y rotación en vuelo solo para el mismo par de cookies. */
function renew(refreshToken: string, access: string | undefined): Promise<AuthTokens | null> {
  const key = createHash('sha256').update(JSON.stringify([refreshToken, access])).digest('hex');
  const existing = pending.get(key);
  if (existing) return existing;
  const operation = import('@/features/auth/services/auth-service')
    .then(async ({ AuthService }) => {
      let checked = !access;
      const attempt = async () => {
        if (!checked && access) {
          if (!await AuthService.needsRenewal(access, refreshToken)) return null;
          checked = true;
        }
        return AuthService.refresh({ refreshToken, browserRecovery: true });
      };
      try {
        return await attempt();
      } catch (error) {
        if (error instanceof ActionError) throw error;
        // Reintentar la preparación, no la petición que ejecuta la mutación.
        await new Promise<void>(resolve => setTimeout(resolve, 100));
        try {
          return await attempt();
        } catch (retryError) {
          // A lost database response can hide a committed rotation.
          if (retryError instanceof ActionError && retryError.code === 'SESSION_EXPIRED') throw error;
          throw retryError;
        }
      }
    }).finally(() => pending.delete(key));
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
    const tokens = await renew(refreshToken, request.cookies.get('auth_token')?.value);
    if (!tokens) return null;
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
    const conflict = error instanceof ActionError && error.code === 'SESSION_RENEWAL_RACE';
    if (error instanceof ActionError && !conflict) return null;
    // Never clear or replace cookies on the request that did not complete renewal.
    return NextResponse.json(
      { error: 'No se pudo renovar la sesión. Vuelve a intentarlo.', code: 'AUTH_RENEWAL_RETRY' },
      { status: conflict ? 409 : 503, headers: { 'Cache-Control': 'private, no-store', 'Retry-After': '1' } },
    );
  }
}
