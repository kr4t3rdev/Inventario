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
 * Cierra sesión sin depender de Server Action IDs y siempre limpia cookies del cliente.
 */
export async function POST(request: Request) {
  try {
    const authResult = await authenticateUser(request as never);

    if (!('status' in authResult)) {
      const sessionToken = extractSessionToken(request);
      if (sessionToken) {
        await AuthService.logout({ user: authResult.user, sessionToken });
      }
    } else if (!request.headers.has('authorization')) {
      const refresh = new NextRequest(request.url, { headers: request.headers })
        .cookies.get('refreshToken')?.value;
      if (refresh) await AuthService.revokeRefresh(refresh);
    }
  } catch (error) {
    console.error('Error en logout route:', error);
  }

  return buildLogoutResponse();
}
