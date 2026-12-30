import { describe, expect, it } from 'vitest';
import { buildTemporalCalendarReport } from '../temporal-calendar-report';

const range = {
  start: '2026-11-01',
  endExclusive: '2026-11-02',
  timeZone: 'America/New_York',
};
const events = (...iso: string[]) => iso.map((timestamp) => new Date(timestamp));

describe('DTO de calendario de ocurrencias observadas', () => {
  it('identifica rango civil y metric sin representar apertura ni importes', () => {
    const report = buildTemporalCalendarReport(events(
      '2026-11-01T05:30:00Z', '2026-11-01T06:30:00Z',
      '2026-11-02T05:00:00Z', // fin exclusivo, no pertenece al rango
    ), range);

    expect(report.range).toEqual(range);
    expect(report.metric).toBe('OBSERVED_OCCURRENCES');
    expect(report.dayScope).toBe('OBSERVED_DATES_ONLY');
    expect(report.opening).toBe('NOT_EVALUATED');
    expect(report.total).toBe(2);
    expect(report.days).toEqual([{ date: '2026-11-01', count: 2 }]);
    expect(report.hours[1]).toEqual({ hour: 1, count: 2 });
    expect(report.weekdayHours[0]).toMatchObject({ weekday: 0 });
    expect(report.weekdayHours[0].hours[1]).toEqual({ hour: 1, count: 2 });
    expect(Object.keys(report).sort()).toEqual([
      'dayScope', 'days', 'hours', 'metric', 'opening', 'range', 'total', 'weekdayHours',
    ]);
  });

  it('conserva las sumas y los índices en un DTO JSON estable', () => {
    const report = buildTemporalCalendarReport(events(
      '2026-11-01T04:00:00Z', '2026-11-01T06:30:00Z',
    ), range);

    expect(report.hours.map((row) => row.hour)).toEqual(
      Array.from({ length: 24 }, (_, index) => index),
    );
    expect(report.weekdayHours.map((row) => row.weekday)).toEqual(
      Array.from({ length: 7 }, (_, index) => index),
    );
    expect(report.weekdayHours.every((row) => row.hours.length === 24)).toBe(true);
    expect(report.hours.reduce((sum, row) => sum + row.count, 0)).toBe(report.total);
    expect(report.days.reduce((sum, day) => sum + day.count, 0)).toBe(report.total);
    expect(report.weekdayHours.flatMap((row) => row.hours)
      .reduce((sum, row) => sum + row.count, 0)).toBe(report.total);
    expect(JSON.parse(JSON.stringify(report))).toEqual(report);
  });

  it('muestra cero ocurrencias observadas, no un día cerrado ni una hora abierta', () => {
    const report = buildTemporalCalendarReport([], range);
    expect(report.total).toBe(0);
    expect(report.days).toEqual([]);
    expect(report.hours.every((row) => row.count === 0)).toBe(true);
    expect(report.opening).toBe('NOT_EVALUATED');
  });

  it('mantiene las validaciones de zona, rango e instante del núcleo previo', () => {
    expect(() => buildTemporalCalendarReport([], { ...range, timeZone: 'Bogus/Zone' })).toThrow(RangeError);
    expect(() => buildTemporalCalendarReport([], { ...range, endExclusive: range.start })).toThrow(RangeError);
    expect(() => buildTemporalCalendarReport(events('invalid'), range)).toThrow(RangeError);
  });
});
