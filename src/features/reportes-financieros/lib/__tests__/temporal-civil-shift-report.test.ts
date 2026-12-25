import { describe, expect, it } from 'vitest';
import { buildTemporalCivilWindow } from '../temporal-civil-window';
import { normalizeObservedShiftIntervals, type ObservedShiftSource } from '../temporal-shift-intervals';
import { assembleCivilObservedShiftReport } from '../temporal-civil-shift-report';
import type { TemporalCalendarRange } from '../temporal-calendar-report';

const h = 3_600_000;
const dt = (at: string) => new Date(at);
const range = { start: '2026-12-01', endExclusive: '2026-12-02', timeZone: 'America/New_York' };
const shift = (id: string, pv: string, start: string, end: string | null, estado: 'CERRADO' | 'ABIERTO' = 'CERRADO'): ObservedShiftSource => ({
  id, puntoDeVentaId: pv, tipo: 'NORMAL', estado,
  fechaApertura: dt(start), fechaCierre: end === null ? null : dt(end),
});
const envelope = (rows: ObservedShiftSource[], civil: TemporalCalendarRange = range) =>
  normalizeObservedShiftIntervals(rows, buildTemporalCivilWindow(civil).queryRange);

describe('assembleCivilObservedShiftReport', () => {
  it('trims duration from both padding days without merging point-of-sale evidence', () => {
    const evidence = envelope([
      shift('start', 'pv1', '2026-12-01T04:30:00Z', '2026-12-01T06:00:00Z'),
      shift('end', 'pv1', '2026-12-02T04:00:00Z', '2026-12-02T06:00:00Z'),
      shift('padding', 'pv2', '2026-12-01T02:00:00Z', '2026-12-01T03:00:00Z'),
      shift('other', 'pv3', '2026-12-01T15:00:00Z', '2026-12-01T16:00:00Z'),
    ]);
    const report = assembleCivilObservedShiftReport(evidence, range);
    expect(report.status).toBe('OBSERVED_INTERVALS');
    expect(report.coverage).toBe('NOT_CERTIFIED');
    expect(report.points.map(({ pointOfSaleId, milliseconds }) => [pointOfSaleId, milliseconds]))
      .toEqual([['pv1', 2 * h], ['pv3', h]]);
    expect(report.points[0].hours[0]).toBe(h);
    expect(report.points[0].hours[23]).toBe(h);
    expect(report.points[0].hours.reduce((sum, ms) => sum + ms, 0)).toBe(2 * h);
    expect(report.points[0].days.map(({ date }) => date)).toEqual([range.start]);
  });

  it('reports UNKNOWN if only padding has duration and keeps unresolved envelope candidates labeled', () => {
    const evidence = envelope([
      shift('padding', 'pv1', '2026-12-01T02:00:00Z', '2026-12-01T03:00:00Z'),
      shift('open', 'pv1', '2026-11-30T23:00:00Z', null, 'ABIERTO'),
    ]);
    const report = assembleCivilObservedShiftReport(evidence, range);
    expect(report.status).toBe('UNKNOWN');
    expect(report.points).toEqual([]);
    expect(report.coverage).toBe('NOT_CERTIFIED');
    expect(report.unresolvedCandidateShifts).toEqual({
      scope: 'QUERY_ENVELOPE_NOT_CIVIL_PERIOD', shifts: evidence.unresolved,
    });
  });

  it('does not turn a skipped local date into zero hours of business opening', () => {
    const skipped = { start: '2011-12-30', endExclusive: '2011-12-31', timeZone: 'Pacific/Apia' };
    const evidence = envelope([shift('skip', 'pv', '2011-12-30T08:00:00Z', '2011-12-30T12:00:00Z')], skipped);
    const report = assembleCivilObservedShiftReport(evidence, skipped);
    expect(report.status).toBe('UNKNOWN');
    expect(report.points).toEqual([]);
  });

  it('preserves duration through repeated DST hours without claiming total coverage', () => {
    const fall = { start: '2026-11-01', endExclusive: '2026-11-02', timeZone: 'America/New_York' };
    const evidence = envelope([
      shift('fall', 'pv', '2026-11-01T05:30:00Z', '2026-11-01T07:30:00Z'),
      shift('unknown', 'pv', '2026-11-01T08:00:00Z', null, 'ABIERTO'),
    ], fall);
    const report = assembleCivilObservedShiftReport(evidence, fall);
    expect(report.status).toBe('OBSERVED_INTERVALS');
    expect(report.coverage).toBe('NOT_CERTIFIED');
    expect(report.points[0].milliseconds).toBe(2 * h);
    expect(report.points[0].hours[1]).toBe(1.5 * h);
    expect(report.points[0].hours[2]).toBe(0.5 * h);
    expect(report.unresolvedCandidateShifts.shifts).toHaveLength(1);
  });
});
