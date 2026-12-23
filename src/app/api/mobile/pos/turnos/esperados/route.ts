import { authenticateUser } from '@/lib/auth-middleware';
import { errorResponse, successResponse } from '@/lib/api-response';
import prisma from '@/lib/prisma';
import { requireFeature } from '@/lib/services/tenant-scope';
import { getShiftExpected } from '@/features/turnos-pos/shift-expected';

export const dynamic = 'force-dynamic';

/**
 * @description Mobile expected-amounts-for-arqueo endpoint. Mirrors getEsperadosArqueoAction.
 * @param {Request} request - Incoming authenticated request with ?turnoId=.
 * @returns {Promise<Response>} Expected amounts payload.
 */
export async function GET(request: Request) {
  const authResult = await authenticateUser(request as never);
  if ('status' in authResult) {
    return authResult as Response;
  }
  const tenantId = authResult.user.tenantId;
  if (!tenantId) {
    return errorResponse('Tenant no identificado', 403, 'TENANT_REQUIRED');
  }

  try {
    requireFeature(authResult.user, 'turnos-pos', 'gestionar turnos POS');
    const turnoId = new URL(request.url).searchParams.get('turnoId');
    if (!turnoId) {
      return errorResponse('El turno es requerido', 400, 'VALIDATION_ERROR');
    }

    const turno = await prisma.turnoPuntoVenta.findFirst({ where: { id: turnoId, tenantId } });
    if (!turno) return errorResponse('Turno no encontrado', 404, 'NOT_FOUND');
    return successResponse(await getShiftExpected(prisma, { ...turno, tenantId }));
  } catch (error) {
    console.error('Error al consultar esperados (mobile):', error);
    return errorResponse('Error interno del servidor', 500, 'INTERNAL_ERROR');
  }
}