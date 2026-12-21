import { authenticateUser } from '@/lib/auth-middleware';
import { AuthService } from '@/features/auth/services/auth-service';
import { errorResponse, successResponse } from '@/lib/api-response';
import { extractBearerToken } from '@/lib/auth/session-token';

export const dynamic = 'force-dynamic';

/**
 * @description Mobile logout endpoint that deactivates the authenticated session.
 * @param {Request} request - Incoming authenticated request.
 * @returns {Promise<Response>} Logout result.
 */
export async function POST(request: Request) {
  const authResult = await authenticateUser(request as never);
  if ('status' in authResult) {
    return authResult as Response;
  }

  try {
    const sessionToken = extractBearerToken(request);
    if (!sessionToken) {
      return errorResponse('Token no proporcionado', 401, 'AUTH_REQUIRED');
    }

    await AuthService.logout({ user: authResult.user, sessionToken });
    return successResponse({ success: true, message: 'Logout exitoso' });
  } catch (error) {
    console.error('Error en mobile logout route:', error);
    return errorResponse('Error interno del servidor', 500, 'INTERNAL_ERROR');
  }
}
