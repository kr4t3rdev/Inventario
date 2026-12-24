import { ActionError } from '@/lib/server-actions';
import { authenticateUser } from '@/lib/auth-middleware';
import { requireFeature } from '@/lib/services/tenant-scope';
import { errorResponse, successResponse } from '@/lib/api-response';
import { AccountingOperationsMutationService } from '@/features/contabilidad/services/accounting-operations-mutation-service';
import { z } from 'zod';

export const dynamic = 'force-dynamic';

interface RouteContext {
  params: Promise<{ id: string }>;
}

function mapActionErrorStatus(code: string): number {
  switch (code) {
    case 'NOT_FOUND':
      return 404;
    case 'FORBIDDEN':
    case 'FEATURE_NOT_AVAILABLE':
    case 'TENANT_REQUIRED':
      return 403;
    case 'IDEMPOTENCY_CONFLICT':
      return 409;
    case 'VALIDATION_ERROR':
      return 400;
    default:
      return 400;
  }
}

export async function POST(request: Request, context: RouteContext) {
  const authResult = await authenticateUser(request as never);
  if ('status' in authResult) {
    return authResult as Response;
  }

  try {
    requireFeature(authResult.user, 'inyeccion-capital', 'registrar pagos de deuda');

    const { id } = await context.params;
    const body = await request.json();
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return errorResponse('Datos del pago inválidos', 400, 'VALIDATION_ERROR');
    }
    if (body.inyeccionId != null && body.inyeccionId !== id) {
      return errorResponse('La deuda no coincide con la ruta', 400, 'VALIDATION_ERROR');
    }
    const headerKey = request.headers.get('Idempotency-Key') ?? undefined;
    if (body.idempotencyKey && headerKey && body.idempotencyKey !== headerKey) {
      return errorResponse('Claves de idempotencia contradictorias', 400, 'VALIDATION_ERROR');
    }
    const idempotencyKey = body.idempotencyKey ?? headerKey;
    if (typeof idempotencyKey !== 'string' || !idempotencyKey.trim()) {
      return errorResponse('Se requiere una clave de idempotencia', 400, 'VALIDATION_ERROR');
    }
    const result = await AccountingOperationsMutationService.registerCapitalPayment({
      input: { ...body, inyeccionId: id, idempotencyKey },
      user: authResult.user,
    });
    return successResponse(result);
  } catch (error) {
    if (error instanceof z.ZodError) return errorResponse('Datos del pago inválidos', 400, 'VALIDATION_ERROR');
    if (error instanceof ActionError) {
      return errorResponse(error.message, mapActionErrorStatus(error.code), error.code);
    }
    console.error('Error en mobile accounting capital payments route:', error);
    return errorResponse('Error interno del servidor', 500, 'INTERNAL_ERROR');
  }
}
