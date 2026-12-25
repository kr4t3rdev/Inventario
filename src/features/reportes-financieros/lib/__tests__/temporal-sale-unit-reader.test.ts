import { describe, expect, it, vi } from 'vitest';
import { readSaleDocumentaryUnits, type SaleDocumentaryUnitDb } from '../temporal-sale-unit-reader';
import type { TemporalProductFact } from '../temporal-product-facts';

const at = new Date('2026-12-01T14:00:00Z');
const sale = (id: string): TemporalProductFact => ({
  kind: 'SALE', id, saleId: id, at, dateSource: 'costoVentaFecha', salePointOfSaleId: 'pv',
});
const decimal = (value: string) => ({ toFixed: () => value });
const item = (id: string, overrides: Record<string, unknown> = {}) => ({
  id, productoId: 'p', cantidad: 12, unidadOrigenId: 'box', cantidadOrigen: 2,
  factorAStockAplicado: decimal('6'), unidadBaseIdSnapshot: 'pieces', ...overrides,
});
const row = (id: string, items: unknown[], productoId: string | null = null) =>
  ({ ventaId: id, costoVentaFecha: at, productoId, items });
function fixture(rows: unknown[]) {
  const read = vi.fn().mockResolvedValue(rows);
  const db = { venta: { findMany: read } } as unknown as SaleDocumentaryUnitDb;
  return { db, read };
}

describe('readSaleDocumentaryUnits', () => {
  it('projects normalized historical stock units once per line of selected sale documents', async () => {
    const { db, read } = fixture([row('v', [item('line'), item('fraction', {
      cantidad: 1, cantidadOrigen: 2, factorAStockAplicado: decimal('0.5'),
    })])]);
    expect(await readSaleDocumentaryUnits(db, 'tenant', [sale('v')])).toEqual({
      scope: 'SALE_DOCUMENTARY_UNITS_ONLY',
      units: [
        { kind: 'SALE', id: 'line', productId: 'p', unitId: 'pieces', quantityBase: '12' },
        { kind: 'SALE', id: 'fraction', productId: 'p', unitId: 'pieces', quantityBase: '1' },
      ], unresolvedSources: [],
    });
    expect(read).toHaveBeenCalledWith({
      where: { tenantId: 'tenant', ventaId: { in: ['v'] }, ventaPadreId: null, deletedAt: null,
        estado: { in: ['ENTREGADA', 'FACTURADA'] } },
      select: { ventaId: true, costoVentaFecha: true, productoId: true, items: { select: {
        id: true, productoId: true, cantidad: true, unidadOrigenId: true, cantidadOrigen: true,
        factorAStockAplicado: true, unidadBaseIdSnapshot: true,
      } } },
    });
  });

  it('keeps missing or inconsistent historical snapshots N/D without deriving quantity', async () => {
    const { db } = fixture([row('v', [
      item('missing', { unidadBaseIdSnapshot: null, cantidadOrigen: null }),
      item('inconsistent', { cantidad: 11 }),
      item('same-unit-invalid', { unidadOrigenId: 'pieces' }),
    ])]);
    const result = await readSaleDocumentaryUnits(db, 'tenant', [sale('v')]);
    expect(result.units).toEqual(['missing', 'inconsistent', 'same-unit-invalid'].map(id => ({
      kind: 'SALE', id, productId: 'p', unitId: null, quantityBase: null,
    })));
    expect(result.unresolvedSources.map(({ reason }) => reason)).toEqual([
      'MISSING_HISTORICAL_SNAPSHOT', 'INCONSISTENT_HISTORICAL_SNAPSHOT', 'INCONSISTENT_HISTORICAL_SNAPSHOT',
    ]);
  });

  it('does not invent lines for legacy documents or missing/mismatched sources', async () => {
    const { db } = fixture([row('legacy', [], 'p'), { ...row('changed', [item('line')]), costoVentaFecha: new Date('2026-12-02') }]);
    const result = await readSaleDocumentaryUnits(db, 'tenant', [sale('legacy'), sale('missing'), sale('changed')]);
    expect(result.units).toEqual([]);
    expect(result.unresolvedSources).toEqual([
      { saleId: 'legacy', lineId: null, productId: 'p', reason: 'MISSING_SALE_LINES' },
      { saleId: 'missing', lineId: null, productId: null, reason: 'MISSING_SALE_SOURCE' },
      { saleId: 'changed', lineId: null, productId: null, reason: 'SALE_SOURCE_MISMATCH' },
    ]);
  });

  it('rejects duplicate selected sale document and does not query if only returns or no sales', async () => {
    const { db, read } = fixture([]);
    expect(await readSaleDocumentaryUnits(db, 'tenant', [{ ...sale('d'), kind: 'RETURN', dateSource: 'createdAt' }])).toEqual({
      scope: 'SALE_DOCUMENTARY_UNITS_ONLY', units: [], unresolvedSources: [],
    });
    await expect(readSaleDocumentaryUnits(db, 'tenant', [sale('v'), sale('v')])).rejects.toThrow(RangeError);
    expect(read).not.toHaveBeenCalled();
  });
});
