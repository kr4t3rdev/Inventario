import { describe, expect, it } from 'vitest';
import { normalizeObservedShiftIntervals, type ObservedShiftSource } from '../temporal-shift-intervals';

const dt = (value: string) => new Date(value);
const h = 3_600_000;
const range = {
  start: dt('2026-12-01T00:00:00Z'), endExclusive: dt('2026-12-02T00:00:00Z'),
};
const shift = (overrides: Partial<ObservedShiftSource> = {}): ObservedShiftSource => ({
  id: 't1', puntoDeVentaId: 'pv1', estado: 'CERRADO', tipo: 'NORMAL',
  fechaApertura: dt('2026-12-01T08:00:00Z'), fechaCierre: dt('2026-12-01T12:00:00Z'),
  ...overrides,
});

describe('normalizeObservedShiftIntervals', () => {
  it('unions overlaps and adjacent observed shifts per point, not across points', () => {
    const result = normalizeObservedShiftIntervals([
      shift({ id: 't2', tipo: 'AUTO', fechaApertura: dt('2026-12-01T10:00:00Z'), fechaCierre: dt('2026-12-01T14:00:00Z') }),
      shift(), shift({ id: 't3', fechaApertura: dt('2026-12-01T14:00:00Z'), fechaCierre: dt('2026-12-01T15:00:00Z') }),
      shift({ id: 't4', puntoDeVentaId: 'pv2' }),
    ], range);
    expect(result.status).toBe('OBSERVED_INTERVALS');
    expect(result.points).toEqual([
      { pointOfSaleId: 'pv1', milliseconds: 7 * h, intervals: [{
        start: dt('2026-12-01T08:00:00Z'), endExclusive: dt('2026-12-01T15:00:00Z'),
        sources: [{ id: 't1', type: 'NORMAL' }, { id: 't2', type: 'AUTO' }, { id: 't3', type: 'NORMAL' }],
      }] },
      { pointOfSaleId: 'pv2', milliseconds: 4 * h, intervals: [{
        start: dt('2026-12-01T08:00:00Z'), endExclusive: dt('2026-12-01T12:00:00Z'),
        sources: [{ id: 't4', type: 'NORMAL' }],
      }] },
    ]);
    expect(result.unresolved).toEqual([]);
  });

  it('clips cross-midnight evidence without inventing gaps or outside durations', () => {
    const result = normalizeObservedShiftIntervals([
      shift({ fechaApertura: dt('2026-11-30T22:00:00Z'), fechaCierre: dt('2026-12-01T01:00:00Z') }),
      shift({ id: 't2', fechaApertura: dt('2026-12-01T23:00:00Z'), fechaCierre: dt('2026-12-02T04:00:00Z') }),
      shift({ id: 'outside', fechaApertura: dt('2026-12-02T00:00:00Z'), fechaCierre: dt('2026-12-02T04:00:00Z') }),
    ], range);
    expect(result.points[0].milliseconds).toBe(2 * h);
    expect(result.points[0].intervals.map(({ start, endExclusive }) => [start, endExclusive])).toEqual([
      [range.start, dt('2026-12-01T01:00:00Z')], [dt('2026-12-01T23:00:00Z'), range.endExclusive],
    ]);
  });

  it.each([
    ['2026-03-08T00:00:00-05:00', '2026-03-09T00:00:00-04:00', 23],
    ['2026-11-01T00:00:00-04:00', '2026-11-02T00:00:00-05:00', 25],
  ])('preserves real DST elapsed hours for %s', (start, end, hours) => {
    const bounds = { start: dt(start), endExclusive: dt(end) };
    const result = normalizeObservedShiftIntervals([
      shift({ fechaApertura: bounds.start, fechaCierre: bounds.endExclusive }),
    ], bounds);
    expect(result.points[0].milliseconds).toBe(hours * h);
  });

  it('keeps missing, open and contradictory/document-invalid intervals unresolved', () => {
    const result = normalizeObservedShiftIntervals([
      shift({ estado: 'ABIERTO', fechaCierre: null }),
      shift({ id: 'missing', fechaCierre: null }),
      shift({ id: 'invalid', fechaApertura: new Date(NaN) }),
      shift({ id: 'inverted', fechaCierre: range.start }),
      shift({ id: 'equal', fechaCierre: dt('2026-12-01T08:00:00Z') }),
    ], range);
    expect(result.status).toBe('UNKNOWN');
    expect(result.points).toEqual([]);
    expect(result.unresolved.map((row) => row.id)).toEqual(['t1', 'missing', 'invalid', 'inverted', 'equal']);
  });

  it('absence of observed evidence is unknown, not closed or 0 hours of opening', () => {
    expect(normalizeObservedShiftIntervals([], range)).toEqual({
      status: 'UNKNOWN', points: [], unresolved: [],
    });
    expect(normalizeObservedShiftIntervals([shift()], {
      start: range.endExclusive, endExclusive: dt('2026-12-03T00:00:00Z'),
    }).status).toBe('UNKNOWN');
    expect(() => normalizeObservedShiftIntervals([], { ...range, endExclusive: range.start })).toThrow(RangeError);
  });
});
