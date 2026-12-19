import type { Prisma } from '@/generated/prisma/client';

interface InventoryWriteScope {
  tenantId: string;
  from: Date;
  until: Date;
  afterSequence: bigint;
}

interface InventoryPosition {
  productoId: string;
  tipoUbicacion: string;
  ubicacionId: string;
}

/** @description Identifica una cantidad firmada por ubicación padre y producto. */
function effectKey(row: InventoryPosition, delta: number, transaction: string): string {
  return JSON.stringify([transaction, row.productoId, row.tipoUbicacion, row.ubicacionId, delta]);
}

/**
 * @description Contrasta el kardex con el registro físico de cambios de existencias.
 * @param tx - Transacción que comparte instantánea con la reconstrucción.
 * @param scope - Intervalo del kardex y secuencia de la instantánea inicial acreditada.
 * @returns Sin valor si ambas fuentes contienen los mismos cambios firmados por ubicación.
 */
export async function assertInventoryWriteCoverage(
  tx: Prisma.TransactionClient,
  scope: InventoryWriteScope,
): Promise<void> {
  const { tenantId, from, until, afterSequence } = scope;
  const fail = () => new Error('Escrituras de inventario sin cobertura verificable');
  if (![from, until].every((date) => Number.isFinite(date.getTime())) || from > until ||
    afterSequence < BigInt(0)) throw fail();

  const [moves, writes] = await Promise.all([
    tx.auditoriaMovimientoInventario.findMany({
      where: { tenantId, registradaAt: { gte: from, lt: until } },
      select: {
        productoId: true, tipoUbicacion: true, ubicacionId: true, cantidad: true,
        transaccion: true,
      },
    }),
    tx.auditoriaEscrituraInventario.findMany({
      where: {
        secuencia: { gt: afterSequence },
        OR: [{ tenantId }, { identidadAntes: { path: ['tenantId'], equals: tenantId } }],
      },
      select: {
        productoId: true, tipoUbicacion: true, ubicacionId: true, operacion: true,
        cantidadAntes: true, cantidadDespues: true, identidadAntes: true, transaccion: true,
      },
    }),
  ]);

  const remaining = new Map<string, number>();
  for (const move of moves) {
    if (move.cantidad === 0) continue;
    const key = effectKey(move, move.cantidad, move.transaccion);
    remaining.set(key, (remaining.get(key) ?? 0) + 1);
  }
  for (const write of writes) {
    if (write.identidadAntes !== null ||
      !['INSERT', 'UPDATE', 'DELETE'].includes(write.operacion)) throw fail();
    const delta = (write.cantidadDespues ?? 0) - (write.cantidadAntes ?? 0);
    if (!delta) continue;
    const key = effectKey(write, delta, write.transaccion);
    const count = remaining.get(key);
    if (!count) throw fail();
    if (count === 1) remaining.delete(key);
    else remaining.set(key, count - 1);
  }
  if (remaining.size) throw fail();
}
