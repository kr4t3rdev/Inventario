import { describe, expect, it } from 'vitest';
import { buildTemporalDocumentDisplay } from '../temporal-document-display';
import { assembleCivilProductReport } from '../temporal-civil-product-report';
import { assembleCivilObservedShiftReport } from '../temporal-civil-shift-report';
import { normalizeObservedShiftIntervals, type ObservedShiftSource } from '../temporal-shift-intervals';
import { buildTemporalCivilWindow } from '../temporal-civil-window';
import type { TemporalProductFact, UnresolvedProductFact } from '../temporal-product-facts';

const range = { start: '2026-11-01', endExclusive: '2026-11-02', timeZone: 'America/New_York' };
const dt = (at: string) => new Date(at);
const fact = (id: string, kind: 'SALE' | 'RETURN', at: string): TemporalProductFact => ({
  kind, id, saleId: kind === 'SALE' ? id : 'historical', at: dt(at),
  dateSource: kind === 'SALE' ? 'costoVentaFecha' : 'createdAt', salePointOfSaleId: 'pv',
});
const shift = (id: string, pv: string, start: string, end: string | null): ObservedShiftSource => ({
  id, puntoDeVentaId: pv, tipo: 'NORMAL', estado: end ? 'CERRADO' : 'ABIERTO',
  fechaApertura: dt(start), fechaCierre: end ? dt(end) : null,
});
function report(facts: TemporalProductFact[], shifts: ObservedShiftSource[], unresolved: UnresolvedProductFact[] = []) {
  return {
    range,
    documents: assembleCivilProductReport({ facts, unresolved, undatedSaleDocumentsTenantWide: 2 }, range),
    observedShifts: assembleCivilObservedShiftReport(
      normalizeObservedShiftIntervals(shifts, buildTemporalCivilWindow(range).queryRange), range,
    ),
  };
}

describe('buildTemporalDocumentDisplay', () => {
  it('distinguishes zero documented events from unavailable opening evidence', () => {
    const display = buildTemporalDocumentDisplay(report([], []));
    expect(display.range).toEqual(range);
    expect(display.documentSeries.map(({ kind, total }) => [kind, total])).toEqual([
      ['PRODUCT_SALE_DOCUMENTS', 0], ['PRODUCT_RETURN_DOCUMENTS', 0],
    ]);
    expect(display.documentSeries[0].hours).toHaveLength(24);
    expect(display.documentSeries[0].hours[0].count).toBe(0);
    expect(display.documentSeries[0].weekdayHours).toHaveLength(7);
    expect(display.openingEvidence).toMatchObject({
      status: 'UNKNOWN', coverage: 'NOT_CERTIFIED', points: [],
    });
  });

  it('keeps sale and return counts independent and duration per point without a global denominator', () => {
    const display = buildTemporalDocumentDisplay(report([
      fact('v1', 'SALE', '2026-11-01T05:30:00Z'),
      fact('v2', 'SALE', '2026-11-01T06:30:00Z'),
      fact('d1', 'RETURN', '2026-11-01T06:45:00Z'),
    ], [
      shift('s1', 'pv1', '2026-11-01T05:00:00Z', '2026-11-01T07:00:00Z'),
      shift('s2', 'pv2', '2026-11-01T07:00:00Z', '2026-11-01T08:00:00Z'),
    ]));
    expect(display.documentSeries[0].hours[1].count).toBe(2);
    expect(display.documentSeries[1].hours[1].count).toBe(1);
    expect(display.openingEvidence.coverage).toBe('NOT_CERTIFIED');
    expect(display.openingEvidence.points.map((point) => point.pointOfSaleId)).toEqual(['pv1', 'pv2']);
    const first = display.openingEvidence.points[0];
    expect(first.observedMilliseconds).toBe(7_200_000);
    expect(first.hours[1]).toEqual({ hour: 1, observedMilliseconds: 7_200_000 });
    expect(first.hours[0]).toEqual({ hour: 0, observedMilliseconds: null });
    expect(first.days[0].hours[1].observedMilliseconds).toBe(7_200_000);
    expect(display.openingEvidence).not.toHaveProperty('observedMilliseconds');
    expect(display.openingEvidence).not.toHaveProperty('average');
  });

  it('preserves diagnosis scopes and unresolved shifts without inventing any period evidence', () => {
    const missing: UnresolvedProductFact[] = [{ kind: 'SALE', id: 'missing', saleId: 'missing', reason: 'MISSING_OR_INVALID_INSTANT' }];
    const source = report([], [shift('open', 'pv', '2026-11-01T05:00:00Z', null)], missing);
    const display = buildTemporalDocumentDisplay(source);
    expect(display.diagnostics.documents).toEqual(source.documents.diagnostics);
    expect(display.diagnostics.shifts).toEqual(source.observedShifts.unresolvedCandidateShifts);
    expect(display.openingEvidence.points).toEqual([]);
    expect(display.openingEvidence.status).toBe('UNKNOWN');
    expect(JSON.parse(JSON.stringify(display))).toEqual(display);
  });
});
