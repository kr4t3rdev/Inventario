import type { NextRequest } from 'next/server';
import { errorResponse, successResponse } from '@/lib/api-response';
import { authenticateUser } from '@/lib/auth-middleware';
import { prisma } from '@/lib/prisma';
import { hasFeature } from '@/lib/services/tenant-scope';

export const dynamic = 'force-dynamic';

/**
 * @description Proyección para ventas sin conexión, sin datos bancarios, contactos ni costos.
 * @param {NextRequest} request - Solicitud móvil con permiso de registro de ventas.
 * @returns {Promise<Response>} Asignaciones y precios de la misma versión de la empresa.
 */
export async function GET(request: NextRequest): Promise<Response> {
  const auth = await authenticateUser(request);
  if ('status' in auth) return auth;
  const { tenantId, userId } = auth.user;
  if (!tenantId || !userId) return errorResponse('Empresa no identificada', 403, 'TENANT_REQUIRED');

  try {
    const catalog = await prisma.$transaction(async (tx) => {
      const customers = await tx.cliente.findMany({
        where: { tenantId },
        select: { clienteId: true, nombre: true, listaPrecioId: true },
        orderBy: { nombre: 'asc' },
      });
      const points = await tx.puntoDeVenta.findMany({
        where: { tenantId },
        select: { pvId: true, nombre: true, listaPrecioId: true },
        orderBy: { nombre: 'asc' },
      });
      const defaultList = await tx.listaPrecio.findFirst({
        where: { tenantId, esDefault: true },
        select: { id: true },
      });
      const ids = new Set<string>();
      if (defaultList) ids.add(defaultList.id);
      for (const row of [...customers, ...points]) {
        if (row.listaPrecioId) ids.add(row.listaPrecioId);
      }
      const rows = await tx.precioProducto.findMany({
        where: {
          listaPrecioId: { in: [...ids] },
          listaPrecio: { tenantId },
          producto: { tenantId },
        },
        select: { productoId: true, listaPrecioId: true, precio: true },
      });
      const prices: Record<string, Record<string, number>> = Object.create(null);
      for (const row of rows) {
        const byList = prices[row.productoId] ??= Object.create(null);
        byList[row.listaPrecioId] = row.precio;
      }
      // Se leen en el mismo snapshot: una respuesta perdida no debe descontarse dos veces.
      const stock = await tx.stockUbicacion.findMany({
        where: {
          tenantId,
          tipoUbicacion: 'punto_venta',
          ubicacionId: { in: points.map((point) => point.pvId) },
          producto: { tenantId },
          cantidadDisponible: { gt: 0 },
        },
        select: { ubicacionId: true, productoId: true, cantidadDisponible: true },
      });
      const receipts = await tx.ventaMovilRecibo.findMany({
        where: { tenantId, userId }, select: { clave: true },
      });
      const ajustes = await tx.ajusteInventario.findMany({
        where: { tenantId, creadoPorId: userId, tipoUbicacion: 'punto_venta', operacionMovilId: { not: null } },
        select: { operacionMovilId: true },
      });
      const byPoint: Record<string, Record<string, number>> = Object.create(null);
      for (const point of points) byPoint[point.pvId] = Object.create(null);
      for (const row of stock) byPoint[row.ubicacionId][row.productoId] = row.cantidadDisponible;
      const openShifts: Record<string, string> = Object.create(null);
      if (hasFeature(auth.user, 'turnos-pos')) {
        const shifts = await tx.turnoPuntoVenta.findMany({
          where: {
            tenantId, estado: 'ABIERTO', puntoDeVentaId: { in: points.map((point) => point.pvId) },
          },
          select: { id: true, puntoDeVentaId: true },
        });
        // Un punto ambiguo no tiene una caja segura para el cobro sin conexión.
        const seen = new Set<string>();
        for (const shift of shifts) {
          const point = shift.puntoDeVentaId;
          if (seen.has(point)) delete openShifts[point];
          else openShifts[point] = shift.id;
          seen.add(point);
        }
      }
      return {
        openShifts,
        inventory: {
          byPoint,
          applied: receipts.map((receipt) => receipt.clave),
          appliedAdjustments: ajustes.flatMap((ajuste) => ajuste.operacionMovilId ?? []),
        },
        customers: customers.map(({ clienteId: id, nombre: name, listaPrecioId: listId }) =>
          ({ id, name, listId })),
        points: points.map(({ pvId: id, nombre: name, listaPrecioId: listId }) =>
          ({ id, name, listId })),
        defaultListId: defaultList?.id ?? null,
        prices,
      };
    }, { isolationLevel: 'RepeatableRead' });
    const response = successResponse(catalog);
    response.headers.set('Cache-Control', 'private, no-store');
    return response;
  } catch (error) {
    console.error('Error al preparar el catálogo móvil de ventas:', error);
    return errorResponse('No se pudo preparar el catálogo de ventas.', 500, 'INTERNAL_ERROR');
  }
}
