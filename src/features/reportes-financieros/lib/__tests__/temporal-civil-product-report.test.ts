import { describe, expect, it } from 'vitest';
import { assembleCivilProductReport } from '../temporal-civil-product-report';
import type { TemporalProductFact, UnresolvedProductFact } from '../temporal-product-facts';

const range = { start: '2026-12-01', endExclusive: '2026-12-02', timeZone: 'America/New_York' };
const sale = (id: string, at: string): TemporalProductFact => ({
  kind: 'SALE', id, saleId: id, at: new Date(at),
  dateSource: 'costoVentaFecha', salePointOfSaleId: 'pv',
});
const refund = (id: string, saleId: string, at: string): TemporalProductFact => ({
  kind: 'RETURN', id, saleId, at: new Date(at),
  dateSource: 'createdAt', salePointOfSaleId: 'pv',
});
const result = (facts: TemporalProductFact[], unresolved: UnresolvedProductFact[] = []) => ({
  facts, unresolved, undatedSaleDocumentsTenantWide: 8,
});

describe('assembleCivilProductReport', () => {
  it('excludes candidates from the UTC padding and keeps sale and return series distinct', () => {
    const report = assembleCivilProductReport(result([
      sale('before', '2026-12-01T04:59:59.999Z'),
      sale('start', '2026-12-01T05:00:00Z'),
      sale('end', '2026-12-02T05:00:00Z'),
      refund('d1', 'sale-previous-week', '2026-12-01T20:00:00Z'),
      refund('d2', 'start', '2026-12-02T04:59:59.999Z'),
      refund('d3', 'start', '2026-12-02T05:00:00Z'),
    ]), range);
    expect(report.saleDocuments.total).toBe(1);
    expect(report.saleDocuments.hours[0].count).toBe(1);
    expect(report.returnDocuments.total).toBe(2);
    expect(report.returnDocuments.hours[15].count).toBe(1);
    expect(report.returnDocuments.hours[23].count).toBe(1);
    expect(report.returnDocuments.days).toEqual([{ date: range.start, count: 2 }]);
    expect(report.saleDocuments.opening).toBe('NOT_EVALUATED');
    expect(report.returnDocuments.opening).toBe('NOT_EVALUATED');
  });

  it('counts each documented return without turning it into a second sale or netting amounts', () => {
    const report = assembleCivilProductReport(result([
      sale('v', '2026-12-01T12:00:00Z'),
      refund('d1', 'v', '2026-12-01T13:00:00Z'),
      refund('d2', 'v', '2026-12-01T14:00:00Z'),
    ]), range);
    expect(report.saleDocuments.total).toBe(1);
    expect(report.returnDocuments.total).toBe(2);
  });

  it('preserves diagnostics but does not assign undated documents to the period', () => {
    const unresolved: UnresolvedProductFact[] = [
      { kind: 'SALE', id: 'undated', saleId: 'undated', reason: 'MISSING_OR_INVALID_INSTANT' },
    ];
    const report = assembleCivilProductReport(result([
      refund('d1', 'undated', '2026-12-02T06:00:00Z'),
    ], unresolved), range);
    expect(report.saleDocuments.total).toBe(0);
    expect(report.returnDocuments.total).toBe(0);
    expect(report.diagnostics).toEqual({
      undatedSaleDocumentsTenantWide: 8,
      unresolvedCandidateFacts: { scope: 'QUERY_ENVELOPE_NOT_CIVIL_PERIOD', facts: unresolved },
    });
  });

  it('leaves both occurrence calendars empty on a skipped civil date', () => {
    const report = assembleCivilProductReport(result([
      sale('before', '2011-12-30T09:59:59.999Z'),
      refund('after', 'before', '2011-12-30T10:00:00Z'),
    ]), { start: '2011-12-30', endExclusive: '2011-12-31', timeZone: 'Pacific/Apia' });
    expect(report.saleDocuments.total).toBe(0);
    expect(report.returnDocuments.total).toBe(0);
    expect(report.saleDocuments.days).toEqual([]);
    expect(report.returnDocuments.days).toEqual([]);
    expect(report.saleDocuments.opening).toBe('NOT_EVALUATED');
  });

  it('keeps both occurrences of a repeated hour and distinguishes sale and return', () => {
    const report = assembleCivilProductReport(result([
      sale('first', '2026-11-01T05:30:00Z'),
      sale('second', '2026-11-01T06:30:00Z'),
      refund('d', 'first', '2026-11-01T06:45:00Z'),
    ]), { start: '2026-11-01', endExclusive: '2026-11-02', timeZone: 'America/New_York' });
    expect(report.saleDocuments.hours[1].count).toBe(2);
    expect(report.returnDocuments.hours[1].count).toBe(1);
  });
});
