import { describe, expect, it } from 'vitest';
import { assembleSelectedUnitReport } from '../temporal-unit-report';
import type { readSaleDocumentaryUnits } from '../temporal-sale-unit-reader';
import type { readReturnDocumentaryUnits } from '../temporal-return-unit-reader';
type SaleRead = Awaited<ReturnType<typeof readSaleDocumentaryUnits>>;
type ReturnRead = Awaited<ReturnType<typeof readReturnDocumentaryUnits>>;
const sale = (): SaleRead => ({
  scope: 'SALE_DOCUMENTARY_UNITS_ONLY', unresolvedSources: [],
  units: [{ kind: 'SALE', id: 's1', productId: 'p', unitId: 'pieces', quantityBase: '6' }],
});
const refund = (): ReturnRead => ({
  scope: 'RETURN_DOCUMENTARY_UNITS_ONLY', unresolvedSources: [],
  units: [{ kind: 'RETURN', id: 'r1', productId: 'p', unitId: 'pieces', quantityBase: '3' }],
});
describe('assembleSelectedUnitReport', () => {
  it('composes only selected lines and differentiates general coverage from source coverage', () => {
    const report = assembleSelectedUnitReport(sale(), refund());
    expect(report.scope).toBe('SELECTED_DOCUMENTS_ONLY');
    expect(report.periodCoverage).toBe('NOT_CERTIFIED');
    expect(report.coverage).toBe('COMPLETE');
    expect(report.groups[0]).toMatchObject({ soldUnits: '6', returnedUnits: '3', netUnits: '3' });
  });
  it('keeps known lines but marks sale totals incomplete where a selected document has no lines', () => {
    const s = sale();
    s.unresolvedSources.push({ saleId: 's2', lineId: null, productId: 'other', reason: 'MISSING_SALE_LINES' });
    const report = assembleSelectedUnitReport(s, refund());
    expect(report.coverage).toBe('INCOMPLETE');
    expect(report.groups).toEqual([{
      productId: 'p', unitId: 'pieces', knownSoldUnits: '6', knownReturnedUnits: '3',
      soldUnits: null, returnedUnits: '3', netUnits: null,
    }]);
    expect(report.unresolvedSaleSources).toEqual(s.unresolvedSources);
  });
  it('preserves uncertainty on return source loss even without a return line', () => {
    const r = refund();
    r.units = [];
    r.unresolvedSources.push({ returnId: 'r1', lineId: null, productId: null, reason: 'MISSING_RETURN_SOURCE' });
    const report = assembleSelectedUnitReport(sale(), r);
    expect(report.coverage).toBe('INCOMPLETE');
    expect(report.groups[0]).toMatchObject({ soldUnits: '6', knownReturnedUnits: '0', returnedUnits: null, netUnits: null });
    expect(report.unresolvedReturnSources).toEqual(r.unresolvedSources);
  });
  it('never creates a synthetic line or NO_DOCUMENTS when only unresolved sources exist', () => {
    const s = sale();
    const r = refund();
    s.units = []; r.units = [];
    s.unresolvedSources.push({ saleId: 's1', lineId: null, productId: null, reason: 'MISSING_SALE_SOURCE' });
    expect(assembleSelectedUnitReport(s, r)).toMatchObject({ coverage: 'INCOMPLETE', groups: [], unresolved: [] });
    s.unresolvedSources = [];
    expect(assembleSelectedUnitReport(s, r).coverage).toBe('NO_DOCUMENTS');
  });
  it('retains existing product-specific uncertainty for known lines, not whole-document loss', () => {
    const s = sale();
    s.units.push({ kind: 'SALE', id: 'legacy', productId: 'q', unitId: null, quantityBase: null });
    s.unresolvedSources.push({ saleId: 's2', lineId: 'legacy', productId: 'q', reason: 'MISSING_HISTORICAL_SNAPSHOT' });
    const report = assembleSelectedUnitReport(s, refund());
    expect(report.coverage).toBe('INCOMPLETE');
    expect(report.groups[0].netUnits).toBe('3');
    expect(report.unresolved).toHaveLength(1);
  });
});
