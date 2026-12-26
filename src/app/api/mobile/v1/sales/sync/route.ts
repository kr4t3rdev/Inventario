import { errorResponse } from '@/lib/api-response';
import { POST as createSale } from '@/app/api/mobile/v1/sales/create/route';

export const dynamic = 'force-dynamic';

/**
 * @description Ruta exclusiva para reintentos: un servidor antiguo no debe crear ventas.
 * @param {Request} request - Venta con clave de operación persistente.
 * @returns {Promise<Response>} Resultado de la creación autenticada e idempotente.
 */
export async function POST(request: Request) {
  if (!request.headers.has('Idempotency-Key')) {
    return errorResponse('Falta la clave de la operación.', 400, 'VALIDATION_ERROR');
  }
  return createSale(request);
}
