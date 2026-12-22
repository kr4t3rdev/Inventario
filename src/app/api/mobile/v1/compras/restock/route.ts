import { z } from 'zod';
import { authenticateUser } from '@/lib/auth-middleware';
import { errorResponse, successResponse } from '@/lib/api-response';
import { prisma } from '@/lib/prisma';
import { requirePermission, requireTenant } from '@/lib/services/tenant-scope';
import { ActionError } from '@/lib/server-actions/types';

export const dynamic = 'force-dynamic';

const query = z.object({
  productoId: z.string().min(1).optional(),
  page: z.coerce.number().int().min(1).max(100000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

/** Listar reposiciones del tenant con el permiso de gestión exigido por la compensación. */
export async function GET(request: Request) {
  const auth = await authenticateUser(request as never);
  if ('status' in auth) return auth as Response;
  if (!auth.user.tenantId) return errorResponse('Tenant no identificado', 403, 'TENANT_REQUIRED');
  try {
    const tenantId = requireTenant(auth.user);
    requirePermission(auth.user, 'compras.compras.gestionar', 'gestionar reposiciones');
    const result = query.safeParse(Object.fromEntries(new URL(request.url).searchParams));
    if (!result.success) return errorResponse('Filtros inválidos', 400, 'VALIDATION_ERROR');
    const { page, limit, productoId } = result.data;
    const where = { tenantId, deletedAt: null, tipoOperacion: 'RESTOCK', ...(productoId ? { productoId } : {}) };
    const [rows, total] = await Promise.all([
      prisma.compraProducto.findMany({ where, orderBy: [{ fechaCompra: 'desc' }, { compraProductoId: 'desc' }],
        skip: (page - 1) * limit, take: limit, select: { compraProductoId: true, productoId: true,
          cantidad: true, precioUnitario: true, total: true, estado: true, formaPago: true, fechaCompra: true } }),
      prisma.compraProducto.count({ where }),
    ]);
    return successResponse({
      items: rows.map(row => ({ compraId: row.compraProductoId, productoId: row.productoId, cantidad: row.cantidad,
        precioUnitario: Number(row.precioUnitario), total: Number(row.total), estado: row.estado,
        fechaCompra: row.fechaCompra.toISOString(), puedeAnular: row.estado === 'PENDIENTE' && row.formaPago === 'PAGO_PARCIAL' })),
      pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
    });
  } catch (error) {
    if (error instanceof ActionError && ['FORBIDDEN', 'TENANT_REQUIRED'].includes(error.code))
      return errorResponse(error.message, 403, error.code);
    console.error('Error consultando reposiciones móvil v1:', error);
    return errorResponse('Error interno del servidor', 500, 'INTERNAL_ERROR');
  }
}
