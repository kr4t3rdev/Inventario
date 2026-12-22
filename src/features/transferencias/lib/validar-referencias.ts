import type { Prisma } from '@/generated/prisma/client';
import { ActionError } from '@/lib/server-actions/types';

type Referencias = {
  productoId: string;
  origenId: string | null;
  destinoId: string | null;
  puntoDeVentaOrigenId: string | null;
  puntoDeVentaDestinoId: string | null;
};

/** Valida el documento persistido, incluso si antecede los guards de creación. */
export async function validarReferenciasTraslado(tx: Prisma.TransactionClient, tenantId: string, ref: Referencias) {
  const noEncontrada = () => new ActionError('Referencias de transferencia no verificables; requiere conciliación.', 'NOT_FOUND');
  if (!!ref.origenId === !!ref.puntoDeVentaOrigenId || !!ref.destinoId === !!ref.puntoDeVentaDestinoId ||
      (ref.origenId && ref.origenId === ref.destinoId) ||
      (ref.puntoDeVentaOrigenId && ref.puntoDeVentaOrigenId === ref.puntoDeVentaDestinoId)) {
    throw noEncontrada();
  }
  const producto = await tx.producto.findFirst({ where: { id: ref.productoId, tenantId }, select: { id: true } });
  if (!producto) throw noEncontrada();
  for (const [almacenId, pvId] of [[ref.origenId, ref.puntoDeVentaOrigenId], [ref.destinoId, ref.puntoDeVentaDestinoId]]) {
    const ubicacion = almacenId
      ? await tx.almacen.findFirst({ where: { almacenId, tenantId }, select: { almacenId: true } })
      : await tx.puntoDeVenta.findFirst({ where: { pvId: pvId!, tenantId }, select: { pvId: true } });
    if (!ubicacion) throw noEncontrada();
  }
}
