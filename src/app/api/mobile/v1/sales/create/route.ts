import { z, ZodError } from 'zod';
import { ActionError } from '@/lib/server-actions';
import { authenticateUser } from '@/lib/auth-middleware';
import { errorResponse, successResponse } from '@/lib/api-response';
import { VentaMutationService } from '@/features/ventas/services/venta-mutation-service';

export const dynamic = 'force-dynamic';

function mapActionErrorStatus(code: string): number {
  switch (code) {
    case 'IDEMPOTENCY_CONFLICT':
    case 'IDEMPOTENCY_UNAVAILABLE':
      return 409;
    case 'NOT_FOUND':
      return 404;
    case 'FORBIDDEN':
      return 403;
    case 'VALIDATION_ERROR':
    case 'STOCK_INSUFICIENTE':
    case 'STOCK_INCONSISTENTE':
    case 'FEATURE_NOT_AVAILABLE':
      return 400;
    default:
      return 400;
  }
}

/**
 * @description Mobile sale creation endpoint using bearer auth.
 * @param {Request} request - Incoming authenticated request.
 * @returns {Promise<Response>} Sale creation response.
 */
export async function POST(request: Request) {
  const authResult = await authenticateUser(request as never);
  if ('status' in authResult) {
    return authResult as Response;
  }

  try {
    const body = await request.json().catch((error: unknown) => {
      if (error instanceof SyntaxError) {
        throw new ActionError('El cuerpo de la solicitud no contiene JSON válido', 'VALIDATION_ERROR');
      }
      throw error;
    });
    const key = request.headers.get('Idempotency-Key');
    const result = await VentaMutationService.create({
      ...(key === null ? {} : { idempotencyKey: z.string().uuid().parse(key).toLowerCase() }),
      input: body,
      user: authResult.user,
    });
    return successResponse(result);
  } catch (error) {
    if (error instanceof ZodError) {
      return errorResponse('Datos de venta inválidos', 400, 'VALIDATION_ERROR', error.flatten().fieldErrors);
    }
    if (error instanceof ActionError) {
      return errorResponse(error.message, mapActionErrorStatus(error.code), error.code);
    }
    console.error('Error en mobile sales create route:', error);
    return errorResponse('Error interno del servidor', 500, 'INTERNAL_ERROR');
  }
}
