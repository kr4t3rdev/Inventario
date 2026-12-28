import { revalidatePath } from 'next/cache';
import type { NextRequest } from 'next/server';
import { z } from 'zod';
import { errorResponse, successResponse } from '@/lib/api-response';
import { authenticateUser } from '@/lib/auth-middleware';
import { runWithTenantContext } from '@/lib/db/tenant-context';
import { prisma } from '@/lib/prisma';
import { ActionError } from '@/lib/server-actions';
import { requireFeature, requirePermission } from '@/lib/services/tenant-scope';
import { ajusteMovilSchema } from '@/features/inventario/schemas';
import { aplicarAjuste, versionStockAjuste } from '@/features/inventario/services/ajuste-inventario';

export const dynamic = 'force-dynamic';

/** @description Devuelve un catálogo de existencias y sus versiones para preparar trabajo offline. */
export async function GET(request: NextRequest): Promise<Response> {
  const auth = await authenticateUser(request);
  if ('status' in auth) return auth;
  const { tenantId, userId } = auth.user;
  if (!tenantId) return errorResponse('Empresa no identificada', 403, 'TENANT_REQUIRED');
  try {
    requirePermission(auth.user, 'inventario.productos.consultar', 'consultar existencias');
    requirePermission(auth.user, 'inventario.ajustes.aplicar', 'preparar ajustes');
    requireFeature(auth.user, 'ajustes-inventario', 'ajustes de inventario');
    const snapshot = await runWithTenantContext(tenantId, () => prisma.$transaction(async (tx) => {
      const almacenes = await tx.almacen.findMany({
        where: { tenantId }, select: { almacenId: true, nombre: true }, orderBy: { nombre: 'asc' },
      });
      const puntos = await tx.puntoDeVenta.findMany({
        where: { tenantId }, select: { pvId: true, nombre: true }, orderBy: { nombre: 'asc' },
      });
      const productos = await tx.producto.findMany({
        where: { tenantId }, select: { id: true, nombre: true, codigoNegocio: true, codigoInterno: true },
        orderBy: { nombre: 'asc' },
      });
      const existencias = await tx.stockUbicacion.findMany({
        where: {
          tenantId, producto: { tenantId },
          OR: [
            { tipoUbicacion: 'almacen', ubicacionId: { in: almacenes.map((a) => a.almacenId) } },
            { tipoUbicacion: 'punto_venta', ubicacionId: { in: puntos.map((p) => p.pvId) } },
          ],
        },
        select: {
          id: true, productoId: true, tipoUbicacion: true, ubicacionId: true,
          cantidad: true, cantidadDisponible: true, updatedAt: true,
        },
      });
      const ventas = await tx.ventaMovilRecibo.findMany({
        where: { tenantId, userId }, select: { clave: true },
      });
      return {
        ventasIncluidas: ventas.map((venta) => venta.clave),
        ubicaciones: [
          ...almacenes.map((a) => ({ id: a.almacenId, nombre: a.nombre, tipo: 'almacen' })),
          ...puntos.map((p) => ({ id: p.pvId, nombre: p.nombre, tipo: 'punto_venta' })),
        ],
        productos,
        existencias: existencias.map((row) => ({
          productoId: row.productoId, tipoUbicacion: row.tipoUbicacion, ubicacionId: row.ubicacionId,
          cantidad: row.cantidad, cantidadDisponible: row.cantidadDisponible,
          version: versionStockAjuste(row),
        })),
      };
    }, { isolationLevel: 'RepeatableRead' }));
    const response = successResponse(snapshot);
    response.headers.set('Cache-Control', 'private, no-store');
    return response;
  } catch (error) {
    return errorAjusteMovil(error);
  }
}

/** @description Concilia un ajuste autorizado contra la versión que se mostró al usuario. */
export async function POST(request: NextRequest): Promise<Response> {
  const auth = await authenticateUser(request);
  if ('status' in auth) return auth;
  const { tenantId } = auth.user;
  if (!tenantId) return errorResponse('Empresa no identificada', 403, 'TENANT_REQUIRED');
  try {
    requirePermission(auth.user, 'inventario.ajustes.aplicar', 'aplicar ajustes de existencias');
    const key = z.uuid().safeParse(request.headers.get('Idempotency-Key'));
    const body = ajusteMovilSchema.safeParse(await request.json().catch(() => null));
    if (!key.success || !body.success) {
      return errorResponse('La clave o los datos del ajuste no son válidos.', 400, 'VALIDATION_ERROR');
    }
    const { versionStock, ...input } = body.data;
    const ajuste = await runWithTenantContext(tenantId, () => aplicarAjuste(input, auth.user, {
      id: key.data.toLowerCase(), versionStock,
    }));
    revalidatePath('/busy/inventario/ajustes');
    revalidatePath('/busy/inventario/kardex');
    return successResponse({ id: ajuste.id });
  } catch (error) {
    return errorAjusteMovil(error);
  }
}

/** @description Conserva los códigos de negocio que el cliente necesita para la revisión. */
function errorAjusteMovil(error: unknown): Response {
  if (error instanceof ActionError) {
    if (['FORBIDDEN', 'FEATURE_NOT_AVAILABLE'].includes(error.code)) {
      return errorResponse(error.message, 403, error.code);
    }
    if (error.code === 'IDEMPOTENCY_CONFLICT') {
      return errorResponse(error.message, 409, error.code);
    }
    return errorResponse(error.message, 422, error.code);
  }
  console.error('Error en ajustes móviles:', error);
  return errorResponse('Error interno del servidor', 500, 'INTERNAL_ERROR');
}
