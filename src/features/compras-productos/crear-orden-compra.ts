import { createHash } from 'node:crypto';
import { Prisma } from '@/generated/prisma/client';
import type { AuthenticatedUser } from '@/lib/auth-middleware';
import { prisma } from '@/lib/prisma';
import { ActionError } from '@/lib/server-actions/types';
import { requireFeature, requireTenant } from '@/lib/services/tenant-scope';
import { resolverPrecioProveedor } from '@/features/vendors/pricelist';
import { createOrdenCompraSchema, type CreateOrdenCompraInput } from './schemas-oc';

export const ORDEN_INCLUDE = {
  proveedor: { select: { vendorId: true, nombre: true } },
  items: {
    include: { producto: { select: { id: true, nombre: true, almacenId: true } } },
  },
  recepciones: { include: { items: true }, orderBy: { fecha: 'desc' as const } },
} as const;

/** Crea una orden pendiente sin alterar stock; la clave móvil identifica el mismo intento. */
export async function crearOrdenCompra(
  input: CreateOrdenCompraInput, user: AuthenticatedUser, mobileKey?: string,
) {
  const parsed = createOrdenCompraSchema.parse(input);
  const tenantId = requireTenant(user);
  requireFeature(user, 'ordenes-compra', 'crear órdenes de compra');
  const id = mobileKey
    ? `movil-${createHash('sha256').update(JSON.stringify([tenantId, user.userId, mobileKey])).digest('hex')}`
    : undefined;

  /** Compara proveedor y líneas originales, ignorando orden y cantidades ya recibidas. */
  async function recover() {
    if (!id) return null;
    const found = await prisma.ordenCompra.findUnique({
      where: { tenantId_id: { tenantId, id } }, include: ORDEN_INCLUDE,
    });
    if (!found) return null;
    const lines = (items: CreateOrdenCompraInput['items']) =>
      items.map(({ productoId, cantidadPedida, precioUnitario }) =>
        JSON.stringify([productoId, cantidadPedida, precioUnitario])).sort();
    if (found.proveedorId !== parsed.proveedorId ||
        JSON.stringify(lines(found.items)) !== JSON.stringify(lines(parsed.items))) {
      throw new ActionError('La clave ya corresponde a otra orden.', 'IDEMPOTENCY_CONFLICT');
    }
    return found;
  }

  const existing = await recover();
  if (existing) return existing;
  const proveedor = await prisma.vendor.findFirst({
    where: { vendorId: parsed.proveedorId, tenantId }, select: { vendorId: true },
  });
  if (!proveedor) throw new ActionError('Proveedor no encontrado', 'NOT_FOUND');

  for (const item of parsed.items) {
    const producto = await prisma.producto.findFirst({
      where: { id: item.productoId, tenantId }, select: { id: true },
    });
    if (!producto) throw new ActionError(`Producto ${item.productoId} no encontrado`, 'NOT_FOUND');
  }

  const items = await Promise.all(parsed.items.map(async item => {
    const precioUnitario = item.precioUnitario ?? (id ? null : await resolverPrecioProveedor(prisma, {
      tenantId, proveedorId: parsed.proveedorId, productoId: item.productoId,
    }));
    if (precioUnitario == null) {
      throw new ActionError(
        'Indique el precio de cada producto o registre un precio para el proveedor',
        'PRICE_REQUIRED',
      );
    }
    return { ...item, precioUnitario };
  }));
  const total = items.reduce((sum, item) => sum + item.cantidadPedida * item.precioUnitario, 0);

  try {
    return await prisma.$transaction(async tx => {
      const created = await tx.ordenCompra.create({
        data: { ...(id ? { id } : {}), tenantId, proveedorId: parsed.proveedorId,
          estado: 'BORRADOR', total },
      });
      for (const item of items) {
        await tx.ordenCompraItem.create({
          data: { tenantId, ordenId: created.id, ...item },
        });
      }
      return tx.ordenCompra.findUnique({
        where: { tenantId_id: { tenantId, id: created.id } }, include: ORDEN_INCLUDE,
      });
    });
  } catch (error) {
    if (id && error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      const replay = await recover();
      if (replay) return replay;
    }
    throw error;
  }
}
