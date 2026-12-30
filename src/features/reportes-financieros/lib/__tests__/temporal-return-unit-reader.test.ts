import { describe, expect, it, vi } from 'vitest';
import { readReturnDocumentaryUnits, type ReturnDocumentaryUnitDb } from '../temporal-return-unit-reader';

const at = new Date('2026-12-01T14:00:00Z');
const refund = (id: string) => ({
  kind: 'RETURN' as const, id, saleId: 'old-v', at, dateSource: 'createdAt' as const, salePointOfSaleId: 'pv',
});
const original = (overrides: Record<string, unknown> = {}) => ({
  id: 'original', ventaId: 'old-v', productoId: 'p', cantidad: 12,
  unidadOrigenId: 'box', cantidadOrigen: 2, factorAStockAplicado: { toFixed: () => '6' },
  unidadBaseIdSnapshot: 'pieces', ...overrides,
});
const line = (id: string, overrides: Record<string, unknown> = {}) => ({
  id, ventaItemId: 'original', productoId: 'p', cantidad: 3, ventaItem: original(), ...overrides,
});
const row = (id: string, items: unknown[]) => ({ devolucionId: id, ventaId: 'old-v', createdAt: at, items });
function fixture(rows: unknown[]) {
  const read = vi.fn().mockResolvedValue(rows);
  const db = { devolucionVenta: { findMany: read } } as unknown as ReturnDocumentaryUnitDb;
  return { db, read };
}

describe('readReturnDocumentaryUnits', () => {
  it('reads selected return document and its linked original unit, preserving already-normalized partial quantity', async () => {
    const { db, read } = fixture([row('d', [line('r1')])]);
    const result = await readReturnDocumentaryUnits(db, 'tenant', [refund('d')]);
    expect(result).toEqual({
      scope: 'RETURN_DOCUMENTARY_UNITS_ONLY',
      units: [{ kind: 'RETURN', id: 'r1', productId: 'p', unitId: 'pieces', quantityBase: '3' }],
      unresolvedSources: [],
    });
    expect(read).toHaveBeenCalledWith({
      where: { tenantId: 'tenant', estado: 'REGISTRADA', devolucionId: { in: ['d'] } },
      select: { devolucionId: true, ventaId: true, createdAt: true, items: { select: {
        id: true, ventaItemId: true, productoId: true, cantidad: true,
        ventaItem: { select: { id: true, ventaId: true, productoId: true, cantidad: true,
          unidadOrigenId: true, cantidadOrigen: true, factorAStockAplicado: true, unidadBaseIdSnapshot: true } },
      } } },
    });
  });

  it('does not invent unit conversion from missing or inconsistent original snapshot', async () => {
    const { db } = fixture([row('d', [
      line('missing', { ventaItem: original({ unidadBaseIdSnapshot: null }) }),
      line('inconsistent', { ventaItem: original({ cantidad: 11 }) }),
    ])]);
    const result = await readReturnDocumentaryUnits(db, 'tenant', [refund('d')]);
    expect(result.units).toEqual(['missing', 'inconsistent'].map(id => ({
      kind: 'RETURN', id, productId: 'p', unitId: null, quantityBase: null,
    })));
    expect(result.unresolvedSources.map(({ reason }) => reason)).toEqual(['MISSING_HISTORICAL_SNAPSHOT', 'INCONSISTENT_HISTORICAL_SNAPSHOT']);
  });

  it('does not attribute a mismatched original product or accept quantity exceeding original stock amount', async () => {
    const { db } = fixture([row('d', [
      line('mismatch', { ventaItem: original({ productoId: 'other' }) }),
      line('excess', { cantidad: 13 }),
    ])]);
    const result = await readReturnDocumentaryUnits(db, 'tenant', [refund('d')]);
    expect(result.units).toEqual([
      { kind: 'RETURN', id: 'mismatch', productId: null, unitId: null, quantityBase: null },
      { kind: 'RETURN', id: 'excess', productId: 'p', unitId: 'pieces', quantityBase: null },
    ]);
    expect(result.unresolvedSources.map(({ reason }) => reason)).toEqual(['RETURN_LINE_SOURCE_MISMATCH', 'INVALID_RETURN_QUANTITY']);
  });

  it('retains missing document and line evidence separately, checks own return date, and avoids querying empty or duplicate IDs', async () => {
    const { db, read } = fixture([row('empty', []), { ...row('changed', [line('ignored')]), createdAt: new Date('2026-12-02') }]);
    const result = await readReturnDocumentaryUnits(db, 'tenant', [refund('missing'), refund('empty'), refund('changed')]);
    expect(result.units).toEqual([]);
    expect(result.unresolvedSources.map(({ reason }) => reason)).toEqual([
      'MISSING_RETURN_SOURCE', 'MISSING_RETURN_LINES', 'RETURN_SOURCE_MISMATCH',
    ]);
    read.mockClear();
    expect((await readReturnDocumentaryUnits(db, 'tenant', [])).units).toEqual([]);
    await expect(readReturnDocumentaryUnits(db, 'tenant', [refund('d'), refund('d')])).rejects.toThrow(RangeError);
    expect(read).not.toHaveBeenCalled();
  });
});
