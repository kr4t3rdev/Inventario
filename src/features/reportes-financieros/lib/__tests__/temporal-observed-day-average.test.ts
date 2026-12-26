import { describe, expect, it } from 'vitest';
import { summarizeObservedDaySales } from '../temporal-observed-day-average';
import { buildTemporalCivilWindow } from '../temporal-civil-window';
import { normalizeObservedShiftIntervals, type ObservedShiftSource } from '../temporal-shift-intervals';
import type { TemporalProductFact } from '../temporal-product-facts';

const range = { start: '2026-12-01', endExclusive: '2026-12-05', timeZone: 'UTC' };
const dt = (at: string) => new Date(at);
const sale = (id: string, pv: string, at: string): TemporalProductFact => ({
  kind: 'SALE', id, saleId: id, at: dt(at), dateSource: 'costoVentaFecha', salePointOfSaleId: pv,
});
const shift = (id: string, pv: string, start: string, end: string | null): ObservedShiftSource => ({
  id, puntoDeVentaId: pv, tipo: 'NORMAL', estado: end ? 'CERRADO' : 'ABIERTO',
  fechaApertura: dt(start), fechaCierre: end ? dt(end) : null,
});
const evidence = (rows: ObservedShiftSource[], civil = range) =>
  normalizeObservedShiftIntervals(rows, buildTemporalCivilWindow(civil).queryRange);

describe('summarizeObservedDaySales', () => {
  it('includes documented zero-sale days and flags sales without observed day or interval evidence separately', () => {
    const result = summarizeObservedDaySales([
      sale('v1', 'pv1', '2026-12-01T09:00Z'), sale('v2', 'pv1', '2026-12-01T17:00Z'),
      sale('v3', 'pv1', '2026-12-02T09:00Z'), sale('v4', 'pv1', '2026-12-04T09:00Z'),
      sale('v5', 'pv2', '2026-12-04T09:00Z'),
    ], evidence([
      shift('s1', 'pv1', '2026-12-01T08:00Z', '2026-12-01T12:00Z'),
      shift('s2', 'pv1', '2026-12-02T08:00Z', '2026-12-02T12:00Z'),
      shift('s3', 'pv1', '2026-12-03T08:00Z', '2026-12-03T12:00Z'),
    ]), range);
    expect(result.coverage).toBe('NOT_CERTIFIED');
    expect(result.points[0]).toEqual({
      pointOfSaleId: 'pv1', status: 'OBSERVED_DAYS', observedDays: 3,
      saleDocumentsOnObservedDays: 3, saleDocumentsOnDaysWithoutEvidence: 1,
      saleDocumentsOutsideObservedIntervals: 2, average: { numerator: 3, denominator: 3 },
      days: [{ date: '2026-12-01', saleDocuments: 2 }, { date: '2026-12-02', saleDocuments: 1 },
        { date: '2026-12-03', saleDocuments: 0 }],
    });
    expect(result.points[1]).toMatchObject({
      pointOfSaleId: 'pv2', status: 'UNKNOWN', observedDays: 0,
      saleDocumentsOnDaysWithoutEvidence: 1, saleDocumentsOutsideObservedIntervals: 1, average: null,
    });
  });

  it('keeps distinct points independent and allows zero over an observed day without any sales', () => {
    const result = summarizeObservedDaySales([], evidence([
      shift('s1', 'pv1', '2026-12-01T08:00Z', '2026-12-01T12:00Z'),
      shift('s2', 'pv2', '2026-12-01T08:00Z', '2026-12-01T12:00Z'),
    ]), range);
    expect(result.points.map(({ average }) => average)).toEqual([{ numerator: 0, denominator: 1 }, { numerator: 0, denominator: 1 }]);
    expect(result).not.toHaveProperty('average');
  });

  it('counts one civil day for repeated DST hours and keeps the interval end exclusive', () => {
    const fall = { start: '2026-11-01', endExclusive: '2026-11-02', timeZone: 'America/New_York' };
    const result = summarizeObservedDaySales([
      sale('v1', 'pv', '2026-11-01T05:30Z'), sale('v2', 'pv', '2026-11-01T06:30Z'),
      sale('v3', 'pv', '2026-11-01T07:00Z'),
    ], evidence([shift('s', 'pv', '2026-11-01T05:00Z', '2026-11-01T07:00Z')], fall), fall);
    expect(result.points[0]).toMatchObject({
      observedDays: 1, average: { numerator: 3, denominator: 1 }, saleDocumentsOutsideObservedIntervals: 1,
    });
  });

  it('does not count returns, or invent a day for a skipped local civil date', () => {
    const skipped = { start: '2011-12-30', endExclusive: '2011-12-31', timeZone: 'Pacific/Apia' };
    const result = summarizeObservedDaySales([
      sale('before', 'pv', '2011-12-30T09:59:59Z'), sale('after', 'pv', '2011-12-30T10:00Z'),
      { ...sale('r', 'pv', '2011-12-30T10:00Z'), kind: 'RETURN', dateSource: 'createdAt' },
    ], evidence([shift('s', 'pv', '2011-12-30T08:00Z', '2011-12-30T12:00Z')], skipped), skipped);
    expect(result.points).toEqual([]);
    expect(summarizeObservedDaySales([
      { ...sale('return', 'pv', '2026-12-01T09:00Z'), kind: 'RETURN', dateSource: 'createdAt' },
    ], evidence([shift('s', 'pv', '2026-12-01T08:00Z', '2026-12-01T12:00Z')]), range).points[0].average)
      .toEqual({ numerator: 0, denominator: 1 });
  });

  it('preserves unresolved shift candidates without assigning them to dates, and rejects duplicate sale documents', () => {
    const source = evidence([shift('open', 'pv', '2026-11-30T23:00Z', null)]);
    const result = summarizeObservedDaySales([sale('v', 'pv', '2026-12-01T08:00Z')], source, range);
    expect(result.points[0].average).toBeNull();
    expect(result.unresolvedCandidateShifts).toEqual({ scope: 'QUERY_ENVELOPE_NOT_CIVIL_PERIOD', shifts: source.unresolved });
    expect(() => summarizeObservedDaySales([
      sale('v', 'pv', '2026-12-01T08:00Z'), sale('v', 'pv', '2026-12-01T08:00Z'),
    ], source, range)).toThrow(RangeError);
  });
});
