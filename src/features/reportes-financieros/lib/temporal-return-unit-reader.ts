import type { Prisma } from '@/generated/prisma/client';
import type { TemporalProductFact } from './temporal-product-facts';
import type { DocumentaryUnitFact } from './temporal-product-units';
import { historicalSaleUnitIssue, saleUnitLineSelect } from './temporal-sale-unit-reader';

export type ReturnDocumentaryUnitDb = Pick<Prisma.TransactionClient, 'devolucionVenta'>;

interface UnresolvedReturnUnitSource {
  returnId: string;
  lineId: string | null;
  productId: string | null;
  reason: 'MISSING_RETURN_SOURCE' | 'RETURN_SOURCE_MISMATCH' | 'MISSING_RETURN_LINES'
    | 'RETURN_LINE_SOURCE_MISMATCH' | 'INVALID_RETURN_QUANTITY'
    | 'MISSING_HISTORICAL_SNAPSHOT' | 'INCONSISTENT_HISTORICAL_SNAPSHOT';
}

/**
 * Reads return lines of already-selected documents in the caller's snapshot.
 * The return writer records stock quantity and links it to the original
 * sale line. Use its coherent historical unit, not the current catalog or
 * a second conversion. Per-line evidence does not certify cumulative returns.
 */
export async function readReturnDocumentaryUnits(
  db: ReturnDocumentaryUnitDb,
  tenantId: string,
  selected: readonly TemporalProductFact[],
) {
  const returns = selected.filter((fact) => fact.kind === 'RETURN');
  const ids = returns.map(({ id }) => id);
  if (new Set(ids).size !== ids.length) throw new RangeError('Devolución documental duplicada');
  const units: DocumentaryUnitFact[] = [];
  const unresolvedSources: UnresolvedReturnUnitSource[] = [];

  if (ids.length) {
    const rows = await db.devolucionVenta.findMany({
      where: { tenantId, estado: 'REGISTRADA', devolucionId: { in: ids } },
      select: {
        devolucionId: true, ventaId: true, createdAt: true,
        items: { select: {
          id: true, ventaItemId: true, productoId: true, cantidad: true,
          ventaItem: { select: { ...saleUnitLineSelect, ventaId: true } },
        } },
      },
    });
    const byId = new Map(rows.map((row) => [row.devolucionId, row]));
    for (const fact of returns) {
      const row = byId.get(fact.id);
      const identity = { returnId: fact.id, lineId: null, productId: null };
      if (!row || row.ventaId !== fact.saleId || row.createdAt.getTime() !== fact.at.getTime()) {
        unresolvedSources.push({ ...identity, reason: row ? 'RETURN_SOURCE_MISMATCH' : 'MISSING_RETURN_SOURCE' });
        continue;
      }
      if (!row.items.length) {
        unresolvedSources.push({ ...identity, reason: 'MISSING_RETURN_LINES' });
        continue;
      }
      for (const line of row.items) {
        const origin = line.ventaItem;
        const unitIdentity = { kind: 'RETURN' as const, id: line.id };
        if (!origin || origin.id !== line.ventaItemId || origin.ventaId !== row.ventaId
          || origin.productoId !== line.productoId) {
          units.push({ ...unitIdentity, productId: null, unitId: null, quantityBase: null });
          unresolvedSources.push({ ...identity, lineId: line.id, reason: 'RETURN_LINE_SOURCE_MISMATCH' });
          continue;
        }
        const issue = historicalSaleUnitIssue(origin);
        const invalidQuantity = !Number.isSafeInteger(line.cantidad)
          || line.cantidad <= 0 || line.cantidad > origin.cantidad;
        units.push({
          ...unitIdentity, productId: line.productoId,
          unitId: issue ? null : origin.unidadBaseIdSnapshot,
          quantityBase: issue || invalidQuantity ? null : String(line.cantidad),
        });
        if (issue || invalidQuantity) unresolvedSources.push({
          returnId: fact.id, lineId: line.id, productId: line.productoId,
          reason: issue ?? 'INVALID_RETURN_QUANTITY',
        });
      }
    }
  }
  return { scope: 'RETURN_DOCUMENTARY_UNITS_ONLY' as const, units, unresolvedSources };
}
