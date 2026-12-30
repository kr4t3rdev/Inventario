import { describe, expect, it } from 'vitest';
import { normalizeObservedShiftIntervals } from '../temporal-shift-intervals';
import { distributeObservedShiftHours } from '../temporal-shift-hours';

const h = 3_600_000;
const observed = (start: string, end: string) => {
  const range = { start: new Date(start), endExclusive: new Date(end) };
  return normalizeObservedShiftIntervals([{
    id: 'shift', puntoDeVentaId: 'pv', estado: 'CERRADO', tipo: 'NORMAL',
    fechaApertura: range.start, fechaCierre: range.endExclusive,
  }], range);
};

describe('distributeObservedShiftHours', () => {
  it('conserves exact partial-hour milliseconds at civil midnight in a fractional-offset zone', () => {
    const evidence = observed('2026-12-01T18:10:00.123Z', '2026-12-01T19:30:00.456Z');
    const result = distributeObservedShiftHours(evidence, 'Asia/Kathmandu');
    expect(result.status).toBe('OBSERVED_INTERVALS');
    const point = result.points[0];
    expect(point.days.map((day) => day.date)).toEqual(['2026-12-01', '2026-12-02']);
    expect(point.days[0].hours[23]).toBe(299_877);
    expect(point.days[1].hours[0]).toBe(h);
    expect(point.days[1].hours[1]).toBe(900_456);
    expect(point.hours.reduce((sum, value) => sum + value, 0)).toBe(point.milliseconds);
    expect(point.milliseconds).toBe(evidence.points[0].milliseconds);
  });

  it('omits the skipped civil hour on spring DST and preserves elapsed duration', () => {
    const result = distributeObservedShiftHours(
      observed('2026-03-08T00:00:00-05:00', '2026-03-09T00:00:00-04:00'), 'America/New_York',
    );
    expect(result.points[0].milliseconds).toBe(23 * h);
    expect(result.points[0].hours[2]).toBe(0);
    expect(result.points[0].hours.filter((x) => x === h)).toHaveLength(23);
  });

  it('counts both occurrences of the repeated civil hour on autumn DST', () => {
    const result = distributeObservedShiftHours(
      observed('2026-11-01T00:00:00-04:00', '2026-11-02T00:00:00-05:00'), 'America/New_York',
    );
    expect(result.points[0].milliseconds).toBe(25 * h);
    expect(result.points[0].hours[1]).toBe(2 * h);
    expect(result.points[0].hours.filter((x) => x === h)).toHaveLength(23);
  });

  it('splits a DST transition inside a civil hour, including half-hour changes', () => {
    const result = distributeObservedShiftHours(
      observed('2026-10-04T00:00:00+10:30', '2026-10-05T00:00:00+11:00'), 'Australia/Lord_Howe',
    );
    expect(result.points[0].milliseconds).toBe(23.5 * h);
    expect(result.points[0].hours[2]).toBe(h / 2);
  });

  it('does not infer duration or closure when normalized evidence is absent', () => {
    const evidence = { status: 'UNKNOWN' as const, points: [], unresolved: [{
      id: 'open', pointOfSaleId: 'pv', type: 'NORMAL', reason: 'NOT_CLOSED' as const,
    }] };
    expect(distributeObservedShiftHours(evidence, 'UTC')).toEqual({
      ...evidence, timeZone: 'UTC',
    });
    expect(() => distributeObservedShiftHours(evidence, '')).toThrow(RangeError);
    expect(() => distributeObservedShiftHours(evidence, 'not/a-zone')).toThrow(RangeError);
  });

  it('conserves a partial autumn transition within the original civil hour', () => {
    const result = distributeObservedShiftHours(
      observed('2026-04-05T01:45:00+11:00', '2026-04-05T02:15:00+10:30'), 'Australia/Lord_Howe',
    );
    expect(result.points[0].milliseconds).toBe(h);
    expect(result.points[0].hours[1]).toBe(0.75 * h);
    expect(result.points[0].hours[2]).toBe(0.25 * h);
  });
});
