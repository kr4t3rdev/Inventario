export interface ObservedSalesScope {
  productId: string;
  pointOfSaleId: string;
  unitId: string;
}

export interface ObservedSalesDay extends ObservedSalesScope {
  day: string;
  start: Date;
  endExclusive: Date;
  knownAt: Date | null;
  quantity: number | null;
  status: 'OBSERVED_COMPLETE' | 'PARTIAL' | 'UNKNOWN' | 'CLOSED';
}

function civilOrdinal(day: string) {
  const date = new Date(day + 'T00:00:00.000Z');
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== day) {
    throw new RangeError('Invalid civil date');
  }
  return date.getTime() / 86400000;
}

function knownQuantity(day: ObservedSalesDay, scope: ObservedSalesScope, asOf: Date): number | null {
  const value = day.quantity;
  if (day.productId !== scope.productId || day.pointOfSaleId !== scope.pointOfSaleId || day.unitId !== scope.unitId
    || day.status !== 'OBSERVED_COMPLETE' || value === null || !Number.isSafeInteger(value) || value < 0
    || !day.knownAt || !Number.isFinite(day.knownAt.getTime())
    || day.knownAt < day.endExclusive || day.knownAt > asOf) return null;
  return value;
}

/**
 * One-step naive benchmark of gross observed delivered units, not latent demand.
 * Inputs must come from one explicit civil calendar and documented as-of observations.
 * Does not construct missing days, certify scope coverage, estimate lost sales,
 * or prescribe replenishment. Evaluation minima are supplied by the caller.
 */
export function backtestObservedSales(
  scope: ObservedSalesScope,
  days: readonly ObservedSalesDay[],
  evaluationCutoff: Date,
  minEvaluations: number,
) {
  if (!Number.isFinite(evaluationCutoff.getTime()) || !Number.isSafeInteger(minEvaluations) || minEvaluations < 1) {
    throw new RangeError('Invalid evaluation limits');
  }
  const ordinals = days.map((day, index) => {
    const ordinal = civilOrdinal(day.day);
    const previous = days[index - 1];
    if (!Number.isFinite(day.start.getTime()) || !Number.isFinite(day.endExclusive.getTime())
      || day.start >= day.endExclusive || (previous &&
        (day.day <= previous.day || day.start < previous.endExclusive))) {
      throw new RangeError('Invalid observation chronology');
    }
    return ordinal;
  });

  const folds = days.slice(1).map((target, index) => {
    const train = days[index];
    const shell = { day: target.day, originAt: target.start.toISOString(), predicted: null, actual: null };
    if (ordinals[index + 1] !== ordinals[index] + 1 || train.endExclusive.getTime() !== target.start.getTime()) {
      return { ...shell, status: 'GAP' as const };
    }
    const predicted = knownQuantity(train, scope, target.start);
    if (predicted === null) return { ...shell, status: 'TRAIN_UNAVAILABLE' as const };
    const actual = knownQuantity(target, scope, evaluationCutoff);
    if (actual === null) return { ...shell, status: 'TARGET_UNAVAILABLE' as const };
    return { ...shell, status: 'EVALUATED' as const, predicted, actual };
  });

  let evaluated = 0;
  let error = BigInt(0);
  let actualTotal = BigInt(0);
  for (const fold of folds) {
    if (fold.status !== 'EVALUATED') continue;
    evaluated++;
    error += BigInt(Math.abs(fold.predicted - fold.actual));
    actualTotal += BigInt(fold.actual);
  }
  const enough = evaluated >= minEvaluations;
  return {
    scope: { ...scope }, metric: 'OBSERVED_DELIVERED_UNITS' as const, demand: null,
    minEvaluations, evaluated, skipped: folds.length - evaluated, folds,
    metrics: {
      mae: enough ? { numerator: error.toString(), denominator: String(evaluated) } : null,
      wape: enough && actualTotal > BigInt(0) ? { numerator: error.toString(), denominator: actualTotal.toString() } : null,
    },
  };
}
