import { describe, expect, it } from 'vitest';
import { summarizeDocumentaryUnits, type DocumentaryUnitFact } from '../temporal-product-units';

const sold = (id: string, productId: string | null, unitId: string | null, quantityBase: string | null): DocumentaryUnitFact =>
  ({ kind: 'SALE', id, productId, unitId, quantityBase });
const returned = (id: string, productId: string | null, unitId: string | null, quantityBase: string | null): DocumentaryUnitFact =>
  ({ kind: 'RETURN', id, productId, unitId, quantityBase });

describe('summarizeDocumentaryUnits', () => {
  it('groups compatible proven quantities by product and historical unit, never sums pieces with kilograms', () => {
    const report = summarizeDocumentaryUnits([
      sold('v1', 'a', 'pieces', '3'), returned('r1', 'a', 'pieces', '1'),
      sold('v2', 'b', 'kg', '2'), sold('v3', 'c', 'pieces', '7'),
    ]);
    expect(report.coverage).toBe('COMPLETE');
    expect(report.groups).toEqual([
      { productId: 'a', unitId: 'pieces', knownSoldUnits: '3', knownReturnedUnits: '1', soldUnits: '3', returnedUnits: '1', netUnits: '2' },
      { productId: 'b', unitId: 'kg', knownSoldUnits: '2', knownReturnedUnits: '0', soldUnits: '2', returnedUnits: '0', netUnits: '2' },
      { productId: 'c', unitId: 'pieces', knownSoldUnits: '7', knownReturnedUnits: '0', soldUnits: '7', returnedUnits: '0', netUnits: '7' },
    ]);
    expect(report).not.toHaveProperty('netUnits');
  });

  it('keeps distinct historical units separate for the same product without inventing conversions', () => {
    const report = summarizeDocumentaryUnits([sold('v1', 'a', 'box-old', '1'), sold('v2', 'a', 'pieces', '6')]);
    expect(report.groups.map(({ unitId, netUnits }) => [unitId, netUnits])).toEqual([['box-old', '1'], ['pieces', '6']]);
  });

  it('retains known quantities but makes the affected product and kind incomplete when unit evidence is absent', () => {
    const report = summarizeDocumentaryUnits([
      sold('v1', 'a', 'pieces', '3'), returned('r1', 'a', 'pieces', '1'),
      sold('unknown-unit', 'a', null, '2'), sold('v2', 'b', 'kg', '5'),
    ]);
    expect(report.coverage).toBe('INCOMPLETE');
    expect(report.groups).toEqual([
      { productId: 'a', unitId: 'pieces', knownSoldUnits: '3', knownReturnedUnits: '1', soldUnits: null, returnedUnits: '1', netUnits: null },
      { productId: 'b', unitId: 'kg', knownSoldUnits: '5', knownReturnedUnits: '0', soldUnits: '5', returnedUnits: '0', netUnits: '5' },
    ]);
    expect(report.unresolved).toEqual([{ kind: 'SALE', id: 'unknown-unit', productId: 'a', unitId: null, reason: 'MISSING_HISTORICAL_UNIT' }]);
  });

  it('does not certify any group of the affected kind with missing product, nor convert a missing quantity to zero', () => {
    const report = summarizeDocumentaryUnits([
      sold('known', 'a', 'pieces', '3'), sold('unknown-product', null, 'pieces', '1'),
      returned('unknown-quantity', 'a', 'pieces', null),
    ]);
    expect(report.groups[0]).toMatchObject({ knownSoldUnits: '3', soldUnits: null, returnedUnits: null, netUnits: null });
    expect(report.unresolved.map(({ reason }) => reason)).toEqual(['MISSING_PRODUCT', 'MISSING_OR_INVALID_QUANTITY']);
  });

  it('uses exact base-unit integers, keeps zero distinct from missing, and permits a return-only negative net', () => {
    const report = summarizeDocumentaryUnits([
      sold('large', 'a', 'pieces', '9007199254740993'), sold('zero', 'a', 'pieces', '0'),
      returned('r', 'b', 'kg', '4'),
      sold('invalid', 'c', 'pieces', '1.5'),
    ]);
    expect(report.groups[0].netUnits).toBe('9007199254740993');
    expect(report.groups[1].netUnits).toBe('-4');
    expect(report.groups[2].soldUnits).toBeNull();
    expect(JSON.parse(JSON.stringify(report))).toEqual(report);
  });

  it('rejects duplicate line identity and does not invent groups for an empty period', () => {
    expect(() => summarizeDocumentaryUnits([sold('v1', 'a', 'pieces', '1'), sold('v1', 'a', 'pieces', '1')])).toThrow(RangeError);
    expect(summarizeDocumentaryUnits([])).toEqual({ coverage: 'NO_DOCUMENTS', groups: [], unresolved: [] });
  });
});
