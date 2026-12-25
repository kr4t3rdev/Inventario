import { describe, expect, it } from 'vitest';
import { selectTemporalProductFacts, type ProductSaleSource } from '../temporal-product-facts';

const ordered = new Date('2026-12-01T13:00:00Z');
const delivered = new Date('2026-12-03T16:00:00Z');
const returned = new Date('2026-12-04T20:00:00Z');
const sale = (overrides: Partial<ProductSaleSource> = {}): ProductSaleSource => ({
  ventaId: 'v1', estado: 'ENTREGADA', deletedAt: null, ventaPadreId: null,
  hasProductEvidence: true, costoVentaFecha: delivered, puntoDeVentaId: 'pv1',
  ...overrides,
});
const refund = { devolucionId: 'd1', ventaId: 'v1', estado: 'REGISTRADA' as const, createdAt: returned };

describe('selectTemporalProductFacts', () => {
  it('keeps the documented effective instant for delivered and invoiced product sales', () => {
    const result = selectTemporalProductFacts([
      sale({ ventaId: 'pos', costoVentaFecha: ordered }),
      sale(), sale({ ventaId: 'v2', estado: 'FACTURADA' }),
    ], []);
    expect(result.facts.map(({ id, at, dateSource }) => [id, at, dateSource])).toEqual([
      ['pos', ordered, 'costoVentaFecha'],
      ['v1', delivered, 'costoVentaFecha'],
      ['v2', delivered, 'costoVentaFecha'],
    ]);
    expect(result.unresolved).toEqual([]);
  });

  it('excludes pending, cancelled, deleted, child and non-product documents', () => {
    const result = selectTemporalProductFacts([
      sale({ ventaId: 'pending', estado: 'PEDIDO' }),
      sale({ ventaId: 'cancelled', estado: 'ANULADA' }),
      sale({ ventaId: 'deleted', deletedAt: ordered }),
      sale({ ventaId: 'child', ventaPadreId: 'v1' }),
      sale({ ventaId: 'service', hasProductEvidence: false }),
    ], []);
    expect(result).toEqual({ facts: [], unresolved: [] });
  });

  it('does not invent an effective instant for historical product sales', () => {
    const result = selectTemporalProductFacts([
      sale({ costoVentaFecha: null }),
      sale({ ventaId: 'invalid', costoVentaFecha: new Date(NaN) }),
    ], []);
    expect(result.facts).toEqual([]);
    expect(result.unresolved).toEqual([
      { kind: 'SALE', id: 'v1', saleId: 'v1', reason: 'MISSING_OR_INVALID_INSTANT' },
      { kind: 'SALE', id: 'invalid', saleId: 'invalid', reason: 'MISSING_OR_INVALID_INSTANT' },
    ]);
  });

  it('preserves returns as separate documents by their own date, even if the sale date is missing', () => {
    const result = selectTemporalProductFacts([sale({ costoVentaFecha: null })], [refund]);
    expect(result.facts).toEqual([{
      kind: 'RETURN', id: 'd1', saleId: 'v1', at: returned,
      dateSource: 'createdAt', salePointOfSaleId: 'pv1',
    }]);
    expect(result.unresolved).toHaveLength(1);
  });

  it('excludes void returns and returns on ineligible sales; reports missing evidence', () => {
    const result = selectTemporalProductFacts([sale({ estado: 'ANULADA' }), sale({ ventaId: 'v2' })], [
      refund, { ...refund, devolucionId: 'void', ventaId: 'v2', estado: 'ANULADA' },
      { ...refund, devolucionId: 'missing-parent', ventaId: 'unknown' },
      { ...refund, devolucionId: 'missing-date', ventaId: 'v2', createdAt: null },
    ]);
    expect(result.facts.map((fact) => fact.id)).toEqual(['v2']);
    expect(result.unresolved).toEqual([
      { kind: 'RETURN', id: 'missing-parent', saleId: 'unknown', reason: 'MISSING_SALE' },
      { kind: 'RETURN', id: 'missing-date', saleId: 'v2', reason: 'MISSING_OR_INVALID_INSTANT' },
    ]);
  });

  it('rejects duplicated source documents rather than inflating counts', () => {
    expect(() => selectTemporalProductFacts([sale(), sale()], [])).toThrow(RangeError);
    expect(() => selectTemporalProductFacts([sale()], [refund, refund])).toThrow(RangeError);
  });
});
