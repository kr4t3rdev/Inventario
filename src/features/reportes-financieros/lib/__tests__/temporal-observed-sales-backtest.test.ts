import { describe, expect, it } from 'vitest';
import { backtestObservedSales, type ObservedSalesDay } from '../temporal-observed-sales-backtest';

const scope = { productId: 'p', pointOfSaleId: 'pv', unitId: 'stock-base' };
const instant = (day: number) => new Date(Date.UTC(2026, 11, day));
const sample = (day: number, quantity: number | null, overrides: Partial<ObservedSalesDay> = {}): ObservedSalesDay => ({
  ...scope, day: instant(day).toISOString().slice(0, 10), start: instant(day), endExclusive: instant(day + 1),
  knownAt: instant(day + 1), quantity, status: 'OBSERVED_COMPLETE', ...overrides,
});
const run = (days: ObservedSalesDay[], minimum = 1, cutoff = instant(31)) =>
  backtestObservedSales(scope, days, cutoff, minimum);

describe('walk-forward benchmark of observed delivered units', () => {
  it('only predicts from the preceding civil day; reports exact error ratios', () => {
    const result = run([sample(1, 10), sample(2, 4), sample(3, 6)]);
    expect(result.folds).toMatchObject([
      { day: '2026-12-02', status: 'EVALUATED', predicted: 10, actual: 4 },
      { day: '2026-12-03', status: 'EVALUATED', predicted: 4, actual: 6 },
    ]);
    expect(result.metrics).toEqual({ mae: { numerator: '8', denominator: '2' }, wape: { numerator: '8', denominator: '10' } });
    expect(result).toMatchObject({ metric: 'OBSERVED_DELIVERED_UNITS', demand: null, evaluated: 2, skipped: 0 });
  });

  it('allows explicit observed zero but does not call zero demand; WAPE is N/D when actuals sum to zero', () => {
    expect(run([sample(1, 3), sample(2, 0), sample(3, 0)])).toMatchObject({
      evaluated: 2, demand: null, metrics: { mae: { numerator: '3', denominator: '2' }, wape: null },
    });
  });

  it('does not leak a delayed training observation at the forecast origin', () => {
    const result = run([sample(1, 9, { knownAt: instant(3) }), sample(2, 4)]);
    expect(result.folds).toMatchObject([{ status: 'TRAIN_UNAVAILABLE', predicted: null, actual: null }]);
    expect(result.metrics).toEqual({ mae: null, wape: null });
  });

  it('does not evaluate incomplete, closed, unknown or future-known target days', () => {
    for (const status of ['PARTIAL', 'CLOSED', 'UNKNOWN'] as const) {
      expect(run([sample(1, 9), sample(2, 0, { status })]).folds[0].status).toBe('TARGET_UNAVAILABLE');
    }
    expect(run([sample(1, 9), sample(2, 4, { knownAt: instant(4) })], 1, instant(3)).folds[0].status).toBe('TARGET_UNAVAILABLE');
    expect(run([sample(1, 9), sample(2, 4)], 1, instant(2)).folds[0].status).toBe('TARGET_UNAVAILABLE');
  });

  it('does not bridge a missing day or train on unknown/null quantities', () => {
    expect(run([sample(1, 9), sample(3, 4)]).folds[0].status).toBe('GAP');
    expect(run([sample(1, null), sample(2, 4)]).folds[0].status).toBe('TRAIN_UNAVAILABLE');
    expect(run([sample(1, 0, { status: 'UNKNOWN' }), sample(2, 4)]).folds[0].status).toBe('TRAIN_UNAVAILABLE');
  });

  it('excludes incompatible product, point or historical unit, and invalid quantities', () => {
    for (const overrides of [{ productId: 'other' }, { pointOfSaleId: 'elsewhere' }, { unitId: 'other-unit' }, { quantity: -1 }, { quantity: 1.5 }]) {
      expect(run([sample(1, 9), sample(2, 4, overrides)]).folds[0].status).toBe('TARGET_UNAVAILABLE');
    }
  });

  it('reports N/D below the caller-provided minimum and preserves fold counts', () => {
    expect(run([sample(1, 9), sample(2, 4)], 2)).toMatchObject({
      evaluated: 1, skipped: 0, metrics: { mae: null, wape: null },
    });
    expect(run([], 1)).toMatchObject({ evaluated: 0, skipped: 0, metrics: { mae: null, wape: null } });
  });

  it('rejects invalid ordering, duplicate days, invalid boundaries and invalid minimum', () => {
    expect(() => run([sample(2, 1), sample(1, 1)])).toThrow(RangeError);
    expect(() => run([sample(1, 1), sample(1, 1)])).toThrow(RangeError);
    expect(() => run([sample(1, 1, { day: '2026-02-30' })])).toThrow(RangeError);
    expect(() => run([sample(1, 1, { endExclusive: instant(1) })])).toThrow(RangeError);
    expect(() => run([], 0)).toThrow(RangeError);
  });

  it('uses supplied contiguous civil boundaries, not an assumed 24-hour duration', () => {
    const a = sample(1, 7, { endExclusive: new Date('2026-12-01T23:00Z'), knownAt: new Date('2026-12-01T23:00Z') });
    const b = sample(2, 8, { start: a.endExclusive });
    expect(run([a, b]).folds[0]).toMatchObject({ status: 'EVALUATED', predicted: 7, actual: 8 });
  });
});
