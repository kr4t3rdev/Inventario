import { authenticateUser } from '@/lib/auth-middleware';
import { errorResponse, successResponse } from '@/lib/api-response';
import { requireFeature } from '@/lib/services/tenant-scope';
import { closeShift } from '@/features/turnos-pos/shift-close-service';
import { cerrarTurnoSchema } from '@/features/turnos-pos/schemas';
import { ActionError } from '@/lib/server-actions';

export const dynamic = 'force-dynamic';

/**
 * @description Mobile close-shift endpoint. Mirrors cerrarTurnoAction.
 * @param {Request} request - Incoming authenticated request with { turnoId }.
 * @returns {Promise<Response>} Closed turno payload.
 */
export async function POST(request: Request) {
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
    const parsed = cerrarTurnoSchema.parse(await request.json());

    const cerrado = await closeShift(tenantId, parsed.turnoId);

    return successResponse({ turno: { turnoId: cerrado.id, estado: cerrado.estado, fechaCierre: cerrado.fechaCierre?.toISOString() ?? null } });
  } catch (error) {
    if (error instanceof ActionError) {
      return errorResponse(error.message, error.code === 'NOT_FOUND' ? 404 : ['CONFLICT', 'NO_ARQUEO'].includes(error.code) ? 409 : 400, error.code);
    }
    console.error('Error cerrando turno (mobile):', error);
    return errorResponse('Error interno del servidor', 500, 'INTERNAL_ERROR');
  }
}