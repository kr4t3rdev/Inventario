import { ONBOARDING_TOKEN_COOKIE, onboardingCookieOptions } from '@/features/auth/services/onboarding-session';
import { NextRequest, NextResponse } from 'next/server';
import { AuthService } from '@/features/auth/services/auth-service';
import { authenticateUser } from '@/lib/auth-middleware';
import { extractSessionToken } from '@/lib/auth/session-token';

export const dynamic = 'force-dynamic';

function buildLogoutResponse(): NextResponse {
  const response = NextResponse.json({ message: 'Logout exitoso' });
  response.cookies.set('auth_token', '', {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
    maxAge: 0,
  });
  response.cookies.set('refreshToken', '', {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
    maxAge: 0,
  });
  response.cookies.set(ONBOARDING_TOKEN_COOKIE, '', onboardingCookieOptions());
  return response;
}

/**
 * @description Route Handler estable para /api/auth/logout.
 * Cierra sesión sin depender de Server Action IDs y limpia cookies tras revocar la sesión.
 */
export async function POST(request: Request) {
  try {
    const authResult = await authenticateUser(request as never);

    if (!('status' in authResult)) {
      const sessionToken = extractSessionToken(request);
      if (!sessionToken) return NextResponse.json({ error: 'Sesión no verificada' }, { status: 401 });
      await AuthService.logout({ user: authResult.user, sessionToken });
    } else if (authResult.status >= 500) {
      return NextResponse.json({ error: 'No se pudo cerrar la sesión. Reintente.' }, { status: 503 });
    } else if (!request.headers.has('authorization')) {
      const refresh = new NextRequest(request.url, { headers: request.headers })
        .cookies.get('refreshToken')?.value;
      if (refresh) {
        if (!await AuthService.revokeRefresh(refresh)) {
          return NextResponse.json({ error: 'No se pudo confirmar la revocación. Reintente.' }, { status: 409 });
        }
      } else if (extractSessionToken(request)) {
        return NextResponse.json({ error: 'Sesión no verificada' }, { status: 401 });
      }
    } else {
      return authResult;
    }
  } catch (error) {
    console.error('Error en logout route:', error);
    return NextResponse.json({ error: 'No se pudo cerrar la sesión. Reintente.' }, { status: 503 });
  }

  return buildLogoutResponse();
}
