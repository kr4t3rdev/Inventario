import type { NextRequest } from 'next/server';
import { z } from 'zod';
import type { Prisma } from '@/generated/prisma/client';
import { errorResponse, successResponse } from '@/lib/api-response';
import { authenticateUser } from '@/lib/auth-middleware';
import { runWithTenantContext } from '@/lib/db/tenant-context';
import { prisma } from '@/lib/prisma';
import { ActionError } from '@/lib/server-actions';
import { requireFeature, requirePermission } from '@/lib/services/tenant-scope';
import { capturaConteoMovilSchema } from '@/features/inventario/schemas';
import { sincronizarCapturaConteo } from '@/features/inventario/services/captura-conteo';

export const dynamic = 'force-dynamic';

/** @description Lista pasadas accesibles o entrega un formulario ciego para descargar. */
export async function GET(request: NextRequest): Promise<Response> {
  const auth = await authenticateUser(request);
  if ('status' in auth) return auth;
  const { tenantId, userId } = auth.user;
  if (!tenantId) return errorResponse('Empresa no identificada', 403, 'TENANT_REQUIRED');
  try {
    requirePermission(auth.user, 'inventario.conteos.capturar', 'capturar conteos');
    requireFeature(auth.user, 'conteo-fisico', 'capturar conteos');
    const id = z.string().min(1).max(200).nullable().parse(request.nextUrl.searchParams.get('conteoId'));
    const result = await runWithTenantContext(tenantId, () => prisma.$transaction(async (tx) => {
      const disponibles: Prisma.ConteoInventarioWhereInput = {
        tenantId, ...(id ? { id } : {}),
        lineas: { some: { tenantId } },
        OR: [
          { estado: 'BORRADOR' },
          { estado: 'CONTEO_1', lineas: { none: { OR: [
            { usuario1Id: userId }, { usuario1Id: null }, { conteo1: null },
          ] } } },
        ],
      };
      const conteos = await tx.conteoInventario.findMany({
        where: disponibles,
        select: {
          id: true, estado: true, tipoUbicacion: true, ubicacionId: true, createdAt: true,
          ubicacionHija: { select: { nombre: true } },
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      });
      const [almacenes, puntos] = await Promise.all([
        tx.almacen.findMany({
          where: { tenantId, almacenId: { in: conteos.map((conteo) => conteo.ubicacionId) } },
          select: { almacenId: true, nombre: true },
        }),
        tx.puntoDeVenta.findMany({
          where: { tenantId, pvId: { in: conteos.map((conteo) => conteo.ubicacionId) } },
          select: { pvId: true, nombre: true },
        }),
      ]);
      const nombresAlmacen = new Map(almacenes.map(({ almacenId, nombre }) => [almacenId, nombre]));
      const nombresPunto = new Map(puntos.map(({ pvId, nombre }) => [pvId, nombre]));
      const items = conteos.flatMap((conteo) => {
        const lugares = conteo.tipoUbicacion === 'almacen' ? nombresAlmacen : nombresPunto;
        const nombre = lugares.get(conteo.ubicacionId);
        if (!nombre) return [];
        return [{
          id: conteo.id,
          ubicacion: conteo.ubicacionHija ? `${nombre} · ${conteo.ubicacionHija.nombre}` : nombre,
          pasada: conteo.estado === 'BORRADOR' ? 1 : 2,
          createdAt: conteo.createdAt,
        }];
      });
      if (!id) return { items };
      const conteo = items[0];
      if (!conteo) throw new ActionError('La pasada no está disponible para esta cuenta.', 'NOT_FOUND');
      const lineas = await tx.conteoLinea.findMany({
        where: { tenantId, conteoId: conteo.id }, select: { productoId: true },
      });
      const productos = await tx.producto.findMany({
        where: { tenantId, id: { in: lineas.map((linea) => linea.productoId) } },
        select: { id: true, nombre: true, codigoNegocio: true, codigoInterno: true },
        orderBy: [{ nombre: 'asc' }, { id: 'asc' }],
      });
      if (productos.length !== lineas.length) {
        throw new ActionError('El conteo contiene referencias de producto inválidas.', 'NOT_FOUND');
      }
      return { conteo, productos };
    }, { isolationLevel: 'RepeatableRead' }));
    const response = successResponse(result);
    response.headers.set('Cache-Control', 'private, no-store');
    return response;
  } catch (error) {
    return errorCaptura(error);
  }
}

/** @description Registra la pasada autorizada que se descargó, sin conciliar inventario. */
export async function POST(request: NextRequest): Promise<Response> {
  const auth = await authenticateUser(request);
  if ('status' in auth) return auth;
  const { tenantId } = auth.user;
  if (!tenantId) return errorResponse('Empresa no identificada', 403, 'TENANT_REQUIRED');
  try {
    requirePermission(auth.user, 'inventario.conteos.capturar', 'capturar conteos');
    const clave = z.uuid().parse(request.headers.get('Idempotency-Key')).toLowerCase();
    const { pasada, ...input } = capturaConteoMovilSchema.parse(await request.json().catch(() => null));
    const recibo = await runWithTenantContext(tenantId, () =>
      sincronizarCapturaConteo(input, auth.user, { clave, pasada }));
    return successResponse(recibo);
  } catch (error) {
    return errorCaptura(error);
  }
}

/** @description Distingue las capturas que requieren revisión de un fallo temporal. */
function errorCaptura(error: unknown): Response {
  if (error instanceof z.ZodError) {
    return errorResponse('Los datos de la captura no son válidos.', 400, 'VALIDATION_ERROR');
  }
  if (error instanceof ActionError) {
    if (['FORBIDDEN', 'FEATURE_NOT_AVAILABLE'].includes(error.code)) {
      return errorResponse(error.message, 403, error.code);
    }
    if (error.code === 'IDEMPOTENCY_CONFLICT') return errorResponse(error.message, 409, error.code);
    return errorResponse(error.message, 422, error.code);
  }
  console.error('Error en capturas móviles de conteo:', error);
  return errorResponse('Error interno del servidor', 500, 'INTERNAL_ERROR');
}
