import type { Prisma } from '@/generated/prisma/client';
import type { TemporalProductFact } from './temporal-product-facts';
import type { DocumentaryUnitFact } from './temporal-product-units';

export type SaleDocumentaryUnitDb = Pick<Prisma.TransactionClient, 'venta'>;

export const saleUnitLineSelect = {
  id: true, productoId: true, cantidad: true, unidadOrigenId: true, cantidadOrigen: true,
  factorAStockAplicado: true, unidadBaseIdSnapshot: true,
} satisfies Prisma.VentaItemSelect;

type Line = Prisma.VentaItemGetPayload<{ select: typeof saleUnitLineSelect }>;
type SnapshotIssue = 'MISSING_HISTORICAL_SNAPSHOT' | 'INCONSISTENT_HISTORICAL_SNAPSHOT';
interface UnresolvedSaleUnitSource {
  saleId: string;
  lineId: string | null;
  productId: string | null;
  reason: SnapshotIssue | 'MISSING_SALE_SOURCE' | 'SALE_SOURCE_MISMATCH' | 'MISSING_SALE_LINES';
}

const SCALE = BigInt(100_000_000);
const FACTOR_PATTERN = /^(?:0|[1-9]\d{0,9})(?:\.\d{1,8})?$/;
const knownId = (value: string | null) => !!value && value.trim() === value;
const positiveInt = (value: number) => Number.isSafeInteger(value) && value > 0;

export function historicalSaleUnitIssue(line: Line): SnapshotIssue | null {
  const { cantidad, cantidadOrigen, unidadOrigenId, unidadBaseIdSnapshot, factorAStockAplicado } = line;
  if (!knownId(unidadOrigenId) || !knownId(unidadBaseIdSnapshot)
    || cantidadOrigen === null || factorAStockAplicado === null) {
    return 'MISSING_HISTORICAL_SNAPSHOT';
  }
  const factorText = factorAStockAplicado.toFixed();
  if (!positiveInt(cantidad) || !positiveInt(cantidadOrigen) || !FACTOR_PATTERN.test(factorText)) {
    return 'INCONSISTENT_HISTORICAL_SNAPSHOT';
  }
  const [whole, fraction = ''] = factorText.split('.');
  const factor = BigInt(whole) * SCALE + BigInt(fraction.padEnd(8, '0'));
  if (factor <= BigInt(0) || (unidadOrigenId === unidadBaseIdSnapshot && factor !== SCALE)
    || BigInt(cantidadOrigen) * factor !== BigInt(cantidad) * SCALE) {
    return 'INCONSISTENT_HISTORICAL_SNAPSHOT';
  }
  return null;
}

/** Reads already-selected sale lines in the caller's same transaction.
 * Uses persisted stock quantity only if the historical unit tuple is
 * coherent. No catalog conversion, absent line reconstruction or net claims.
 */
export async function readSaleDocumentaryUnits(
  db: SaleDocumentaryUnitDb,
  tenantId: string,
  selected: readonly TemporalProductFact[],
) {
  const sales = selected.filter((fact) => fact.kind === 'SALE');
  const ids = sales.map(({ id }) => id);
  if (new Set(ids).size !== ids.length) throw new RangeError('Venta documental duplicada');
  const units: DocumentaryUnitFact[] = [];
  const unresolvedSources: UnresolvedSaleUnitSource[] = [];

  if (ids.length) {
    const rows = await db.venta.findMany({
      where: {
        tenantId, ventaId: { in: ids }, ventaPadreId: null, deletedAt: null,
        estado: { in: ['ENTREGADA', 'FACTURADA'] },
      },
      select: { ventaId: true, costoVentaFecha: true, productoId: true, items: { select: saleUnitLineSelect } },
    });
    const byId = new Map(rows.map((row) => [row.ventaId, row]));
    for (const fact of sales) {
      const row = byId.get(fact.id);
      if (!row || row.ventaId !== fact.saleId || row.costoVentaFecha?.getTime() !== fact.at.getTime()) {
        unresolvedSources.push({
          saleId: fact.id, lineId: null, productId: null,
          reason: row ? 'SALE_SOURCE_MISMATCH' : 'MISSING_SALE_SOURCE',
        });
        continue;
      }
      if (!row.items.length) {
        unresolvedSources.push({
          saleId: fact.id, lineId: null, productId: row.productoId, reason: 'MISSING_SALE_LINES',
        });
        continue;
      }
      for (const line of row.items) {
        const issue = historicalSaleUnitIssue(line);
        units.push({
          kind: 'SALE', id: line.id, productId: line.productoId,
          unitId: issue ? null : line.unidadBaseIdSnapshot,
          quantityBase: issue ? null : String(line.cantidad),
        });
        if (issue) unresolvedSources.push({
          saleId: fact.id, lineId: line.id, productId: line.productoId, reason: issue,
        });
      }
    }
  }
  return { scope: 'SALE_DOCUMENTARY_UNITS_ONLY' as const, units, unresolvedSources };
}
