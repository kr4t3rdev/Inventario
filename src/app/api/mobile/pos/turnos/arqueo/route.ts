import { authenticateUser } from '@/lib/auth-middleware';
import { errorResponse, successResponse } from '@/lib/api-response';
import { registerShiftCount } from '@/features/arqueo-caja/shift-count-service';
import { ActionError } from '@/lib/server-actions';
import { requireFeature } from '@/lib/services/tenant-scope';
import { realizarArqueoSchema } from '@/features/arqueo-caja/schemas';

export const dynamic = 'force-dynamic';

/**
 * @description Mobile cash-count (arqueo) endpoint. Mirrors realizarArqueoAction.
 * @param {Request} request - Incoming authenticated request with bill counts.
 * @returns {Promise<Response>} Created arqueo with computed differences.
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
    const parsed = realizarArqueoSchema.parse(await request.json());

    const { arqueo: result, diferencias, advertencia } = await registerShiftCount(tenantId, authResult.user.userId, parsed);
    return successResponse(
      {
        arqueo: {
          arqueoId: result.id,
          turnoId: result.turnoId,
          totalEfectivoCup: result.totalEfectivoCup,
          totalEfectivoUsd: result.totalEfectivoUsd,
          diferenciaCup: result.diferenciaCup,
          diferenciaUsd: result.diferenciaUsd,
          esperadoEfectivoCup: result.esperadoEfectivoCup,
          esperadoTarjeta: result.esperadoTarjeta,
          esperadoTransferencia: result.esperadoTransferencia,
          esperadoCredito: result.esperadoCredito,
          createdAt: result.createdAt.toISOString(),
        },
        diferencias,
        ...(advertencia ? { advertencia } : {}),
      },
      201,
    );
  } catch (error) {
    if (error instanceof ActionError) return errorResponse(error.message, error.code === 'NOT_FOUND' ? 404 : error.code === 'CONFLICT' ? 409 : 400, error.code);
    console.error('Error registrando arqueo (mobile):', error);
    return errorResponse('Error interno del servidor', 500, 'INTERNAL_ERROR');
  }
}