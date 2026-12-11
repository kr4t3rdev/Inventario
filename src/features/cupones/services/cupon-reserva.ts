import type { Prisma } from '@/generated/prisma';
import { ActionError } from '@/lib/server-actions/types';

export type ReservaCupon = {
  tenantId: string;
  ventaId: string;
  cuponId: string;
  clienteId: string | null;
  descuentoAplicado: number;
  canal: string;
};

export async function registrarUsoCupon(tx: Prisma.TransactionClient, data: ReservaCupon): Promise<boolean> {
  const { tenantId, ventaId, cuponId, clienteId, descuentoAplicado, canal } = data;
  if (!Number.isSafeInteger(descuentoAplicado) || descuentoAplicado <= 0) {
    throw new ActionError('Cupón no válido', 'CUPON_INVALIDO');
  }

  // Serializar reintentos y cupones distintos sobre la misma venta.
  const ventas = await tx.$queryRaw<Array<{ clienteId: string | null }>>`
    SELECT "clienteId" FROM "Venta"
    WHERE "ventaId" = ${ventaId} AND "tenantId" = ${tenantId}
      AND "deletedAt" IS NULL AND "estado" NOT IN ('PEDIDO', 'ANULADA')
    FOR UPDATE
  `;
  if (ventas.length !== 1 || ventas[0].clienteId !== clienteId) {
    throw new ActionError('Cupón no válido', 'CUPON_INVALIDO');
  }
  const anterior = await tx.cuponUso.findFirst({ where: { tenantId, ventaId } });
  if (anterior) {
    if (anterior.cuponId === cuponId && anterior.clienteId === clienteId
      && anterior.descuentoAplicado === descuentoAplicado && anterior.canal === canal) return false;
    throw new ActionError('La venta ya tiene otro canje', 'CUPON_CONFLICTO');
  }

  // Todos los nuevos canjes del mismo cupón se serializan en esta fila.
  const cupones = await tx.$queryRaw<Array<{ cuponId: string }>>`
    SELECT "cuponId" FROM "Cupon"
    WHERE "cuponId" = ${cuponId} AND "tenantId" = ${tenantId}
    FOR UPDATE
  `;
  if (cupones.length !== 1) throw new ActionError('Cupón no válido', 'CUPON_INVALIDO');

  await tx.cuponUso.create({ data });
  await tx.cupon.update({ where: { cuponId, tenantId }, data: { vecesUsado: { increment: 1 } } });
  return true;
}
