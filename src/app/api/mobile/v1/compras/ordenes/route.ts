import { z } from 'zod';
import { authenticateUser } from '@/lib/auth-middleware';
import { errorResponse, successResponse } from '@/lib/api-response';
import { runWithTenantContext } from '@/lib/db/tenant-context';
import { ActionError } from '@/lib/server-actions/types';
import { requirePermission, requireTenant } from '@/lib/services/tenant-scope';
import { crearOrdenCompra } from '@/features/compras-productos/crear-orden-compra';

const bodySchema = z.object({
  proveedorId: z.string().min(1),
  items: z.array(z.object({
    productoId: z.string().min(1),
    cantidadPedida: z.number().int().positive().max(2_147_483_647),
    precioUnitario: z.number().int().nonnegative().max(2_147_483_647),
  }).strict()).min(1).max(100),
}).strict().refine(({ items }) =>
  items.reduce((sum, item) => sum + item.cantidadPedida * item.precioUnitario, 0) <= 2_147_483_647,
);

/** Registra una orden móvil en borrador, sin confirmar ni recibir mercancía. */
export async function POST(request: Request) {
  const auth = await authenticateUser(request as never);
  if ('status' in auth) return auth as Response;

  try {
    const tenantId = requireTenant(auth.user);
    requirePermission(auth.user, 'compras.compras.gestionar', 'crear órdenes de compra');
    const key = z.uuid().safeParse(request.headers.get('Idempotency-Key'));
    const parsed = bodySchema.safeParse(await request.json().catch(() => null));
    if (!key.success || !parsed.success) {
      return errorResponse('Revisa la clave y los datos de la orden.', 422, 'VALIDATION_ERROR');
    }
    const order = await runWithTenantContext(tenantId, () =>
      crearOrdenCompra(parsed.data, auth.user, key.data.toLowerCase()));
    if (!order) return errorResponse('No se pudo verificar la orden.', 500, 'INTERNAL_ERROR');
    return successResponse({ id: order.id, estado: order.estado, total: order.total });
  } catch (error) {
    if (error instanceof ActionError) {
      const status = error.code === 'IDEMPOTENCY_CONFLICT' ? 409 :
        ['FORBIDDEN', 'TENANT_REQUIRED', 'FEATURE_NOT_AVAILABLE'].includes(error.code) ? 403 : 422;
      return errorResponse(error.message, status, error.code);
    }
    console.error('[compras/ordenes] No se pudo registrar la orden', error);
    return errorResponse('No se pudo verificar la orden.', 500, 'INTERNAL_ERROR');
  }
}
