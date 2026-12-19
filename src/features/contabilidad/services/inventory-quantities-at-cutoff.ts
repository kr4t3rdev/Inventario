import type { Prisma } from '@/generated/prisma/client';

interface InventoryLocationQuantity {
  productoId: string;
  tipoUbicacion: string;
  ubicacionId: string;
  cantidad: number;
}

interface InventoryCutoffScope {
  tenantId: string;
  from: Date;
  cutoff: Date;
  until: Date;
  opening: readonly InventoryLocationQuantity[];
}

const locationFields = { productoId: true, tipoUbicacion: true, ubicacionId: true, cantidad: true } as const;

/** @description Identifica el agregado padre de una ubicación de inventario. */
function locationKey(row: InventoryLocationQuantity): string {
  return JSON.stringify([row.productoId, row.tipoUbicacion, row.ubicacionId]);
}

/** @description Valida una instantánea y conserva las ubicaciones que tienen existencias. */
function toStockMap(rows: readonly InventoryLocationQuantity[]) {
  const keys = new Set<string>();
  const stock = new Map<string, InventoryLocationQuantity>();
  for (const { productoId, tipoUbicacion, ubicacionId, cantidad } of rows) {
    const entry = { productoId, tipoUbicacion, ubicacionId, cantidad };
    const key = locationKey(entry);
    if (keys.has(key) || !Number.isSafeInteger(cantidad) || cantidad < 0) throw unverifiable();
    keys.add(key);
    if (cantidad > 0) stock.set(key, entry);
  }
  return stock;
}

/** @description Devuelve un error de dominio cuando no se puede reconstruir el stock. */
function unverifiable(): Error {
  return new Error('Inventario no verificable al corte');
}

/**
 * @description Reconstruye cantidades físicas a partir del kardex y un saldo de partida.
 * @param tx - Transacción que comparte instantánea con el control de existencias.
 * @param scope - Saldo inicial, corte efectivo e intervalo de captura auditada.
 * @returns Cantidades por producto y ubicación padre, con límite superior exclusivo.
 */
export async function readInventoryQuantitiesAtCutoff(
  tx: Pick<Prisma.TransactionClient, 'auditoriaMovimientoInventario' | 'stockUbicacion'>,
  scope: InventoryCutoffScope,
): Promise<InventoryLocationQuantity[]> {
  const { tenantId, from, cutoff, until } = scope;
  if (![from, cutoff, until].every((date) => Number.isFinite(date.getTime())) ||
    from > cutoff || cutoff > until) throw unverifiable();

  const [moves, observed] = await Promise.all([
    tx.auditoriaMovimientoInventario.findMany({
      where: { tenantId, registradaAt: { gte: from, lt: until } },
      select: { ...locationFields, fechaEfectiva: true, movimientoId: true },
      orderBy: [{ fechaEfectiva: 'asc' }, { movimientoId: 'asc' }],
    }),
    tx.stockUbicacion.findMany({
      where: { tenantId, producto: { tenantId } },
      select: locationFields,
    }),
  ]);

  const expected = toStockMap(observed);
  const running = toStockMap(scope.opening);
  const atCutoff = new Map(running);
  const seen = new Set<string>();
  for (const move of moves) {
    if (seen.has(move.movimientoId) || !Number.isSafeInteger(move.cantidad)) throw unverifiable();
    seen.add(move.movimientoId);
    const key = locationKey(move);
    const cantidad = (running.get(key)?.cantidad ?? 0) + move.cantidad;
    if (!Number.isSafeInteger(cantidad) || cantidad < 0) throw unverifiable();
    const entry = {
      productoId: move.productoId, tipoUbicacion: move.tipoUbicacion,
      ubicacionId: move.ubicacionId, cantidad,
    };
    if (cantidad) running.set(key, entry);
    else running.delete(key);
    if (move.fechaEfectiva < cutoff) {
      if (cantidad) atCutoff.set(key, entry);
      else atCutoff.delete(key);
    }
  }
  if (running.size !== expected.size ||
    [...running].some(([key, row]) => expected.get(key)?.cantidad !== row.cantidad)) {
    throw unverifiable();
  }

  return [...atCutoff.entries()].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
    .map(([, row]) => row);
}
