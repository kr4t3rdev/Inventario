import { requirePermission } from '@/lib/services/tenant-scope';
import { filtroMermaLectura } from '@/features/mermas/services/filtro-mermas';
import { authenticateUser } from '@/lib/auth-middleware';
import { errorResponse, successResponse } from '@/lib/api-response';
import prisma from '@/lib/prisma';
import { reclamarMerma, revertirStockMerma } from '@/features/mermas/services/movimientos-merma';
import { revertirMermaContableEnTransaccion } from '@/features/contabilidad-formal/services/inventory-adjustment-posting-service';
import { mapMerma } from '../route';

export const dynamic = 'force-dynamic';

interface RouteContext {
  params: Promise<{ id: string }>;
}

const SELECT = {
  mermaId: true,
  productoId: true,
  cantidad: true,
  motivo: true,
  createdAt: true,
  updatedAt: true,
  producto: { select: { id: true, nombre: true, codigoInterno: true } },
} as const;

/**
 * @description Mobile merma detail endpoint (tenant-scoped).
 * @param {Request} request - Incoming authenticated request.
 * @param {RouteContext} context - Route params with merma id.
 * @returns {Promise<Response>} Mapped merma payload.
 */
export async function GET(request: Request, context: RouteContext) {
  const authResult = await authenticateUser(request as never);
  if ('status' in authResult) {
    return authResult as Response;
  }
  const tenantId = authResult.user.tenantId;
  if (!tenantId) {
    return errorResponse('Tenant no identificado', 403, 'TENANT_REQUIRED');
  }

  try {
    requirePermission(authResult.user, 'inventario.mermas.registrar', 'registrar mermas');
    const { id } = await context.params;
    const merma = await prisma.merma.findFirst({
      where: { mermaId: id, ...filtroMermaLectura(tenantId) },
      select: SELECT,
    });
    if (!merma) {
      return errorResponse('Merma no encontrada', 404, 'NOT_FOUND');
    }
    return successResponse(mapMerma(merma as any));
  } catch (error) {
    if ((error as { code?: string })?.code === 'FORBIDDEN') return errorResponse('No tienes permisos para acceder a esta operación', 403, 'FORBIDDEN');
    console.error('Error en mobile merma detail route:', error);
    return errorResponse('Error interno del servidor', 500, 'INTERNAL_ERROR');
  }
}

/**
 * @description Deletes a merma and restores stock to its warehouse.
 * @param {Request} request - Incoming authenticated request.
 * @param {RouteContext} context - Route params with merma id.
 * @returns {Promise<Response>} Deletion confirmation.
 */
export async function DELETE(request: Request, context: RouteContext) {
  const authResult = await authenticateUser(request as never);
  if ('status' in authResult) {
    return authResult as Response;
  }
  const tenantId = authResult.user.tenantId;
  if (!tenantId) {
    return errorResponse('Tenant no identificado', 403, 'TENANT_REQUIRED');
  }

  try {
    requirePermission(authResult.user, 'inventario.mermas.eliminar', 'eliminar mermas');
    const { id } = await context.params;
    const existing = await prisma.merma.findFirst({
      where: { mermaId: id, ...filtroMermaLectura(tenantId) },
      select: { mermaId: true, productoId: true, cantidad: true, almacenId: true, tenantId: true, updatedAt: true },
    });
    if (!existing) {
      return errorResponse('Merma no encontrada', 404, 'NOT_FOUND');
    }

    // Alineado con deleteMermaAction (desktop): anular espejos, revertir
    // kardex y restaurar stock. El kardex y el stock requieren ubicación
    // (almacenId); la anulación del espejo no y siempre aplica.
    await prisma.$transaction(async (tx: any) => {
      await reclamarMerma(tx, { ...existing, tenantId });
      await revertirMermaContableEnTransaccion(tx, {
        tenantId,
        userId: authResult.user.userId,
      }, id);
      await tx.ajusteInventario.updateMany({
        where: { tenantId, origenMermaId: id },
        data: { estado: 'ANULADO' },
      });
      await revertirStockMerma(tx, { ...existing, tenantId, creadoPorId: authResult.user.userId });
      await tx.merma.delete({ where: { mermaId: id } });
    });

    return successResponse({ success: true, mermaId: id });
  } catch (error) {
    if ((error as { code?: string })?.code === 'FORBIDDEN') return errorResponse('No tienes permisos para acceder a esta operación', 403, 'FORBIDDEN');
    const code = (error as { code?: string })?.code;
    if (code === 'NOT_FOUND') return errorResponse('Merma no encontrada o sin referencias verificables', 404, 'NOT_FOUND');
    if (code === 'CONFLICT' || code === 'STOCK_DETALLE_INCONSISTENTE' || code === 'UBICACION_HIJA_INVALIDA')
      return errorResponse('La merma cambió o no permite una reversión verificable', 409, 'CONFLICT');
    console.error('Error eliminando merma (mobile):', error);
    return errorResponse('Error interno del servidor', 500, 'INTERNAL_ERROR');
  }
}
