import { bucketTemporalOccurrences } from './temporal-buckets';
import { buildTemporalCivilWindow } from './temporal-civil-window';
import { assembleCivilObservedShiftReport } from './temporal-civil-shift-report';
import type { TemporalCalendarRange } from './temporal-calendar-report';
import type { TemporalProductFact } from './temporal-product-facts';
import type { ObservedShiftReport } from './temporal-shift-intervals';

type Intervals = ObservedShiftReport['points'][number]['intervals'];

function hasObservedInterval(at: Date, intervals: readonly Intervals[number][]): boolean {
  // B0 normalizes sorted disjoint intervals; locate the latest start <= at.
  let low = 0;
  let high = intervals.length;
  while (low < high) {
    const mid = low + Math.floor((high - low) / 2);
    if (intervals[mid].start <= at) low = mid + 1;
    else high = mid;
  }
  return low > 0 && at < intervals[low - 1].endExclusive;
}

/**
 * Document counts per observed civil date, not revenue or certified opening.
 * Includes observed days with zero sales. Sales outside evidence remain
 * separately visible; no total/denominator spanning points of sale.
 */
export function summarizeObservedDaySales(
  facts: readonly TemporalProductFact[],
  evidence: ObservedShiftReport,
  range: Readonly<TemporalCalendarRange>,
) {
  const window = buildTemporalCivilWindow(range);
  const observed = assembleCivilObservedShiftReport(evidence, range);
  const observedByPoint = new Map(observed.points.map((point) => [point.pointOfSaleId, point]));
  const intervalByPoint = new Map(evidence.points.map((point) => [point.pointOfSaleId, point.intervals]));
  const salesByPoint = new Map<string, Date[]>();
  const seen = new Set<string>();
  for (const fact of facts) {
    if (fact.kind !== 'SALE' || !window.containsInstant(fact.at)) continue;
    if (seen.has(fact.id)) throw new RangeError('Documento de venta duplicado');
    seen.add(fact.id);
    const dates = salesByPoint.get(fact.salePointOfSaleId) ?? [];
    dates.push(fact.at);
    salesByPoint.set(fact.salePointOfSaleId, dates);
  }

  const pointIds = new Set([...observedByPoint.keys(), ...salesByPoint.keys()]);
  const points = [...pointIds].sort((a, b) => a.localeCompare(b)).map((pointOfSaleId) => {
    const occurrences = salesByPoint.get(pointOfSaleId) ?? [];
    const calendar = bucketTemporalOccurrences(occurrences, range.timeZone, range.start, range.endExclusive);
    const counts = new Map(calendar.days.map(({ date, count }) => [date, count]));
    const days = (observedByPoint.get(pointOfSaleId)?.days ?? []).map(({ date }) => ({
      date, saleDocuments: counts.get(date) ?? 0,
    }));
    const saleDocumentsOnObservedDays = days.reduce((sum, day) => sum + day.saleDocuments, 0);
    const observedDays = days.length;
    const intervals = intervalByPoint.get(pointOfSaleId) ?? [];
    return {
      pointOfSaleId, status: observedDays ? 'OBSERVED_DAYS' as const : 'UNKNOWN' as const,
      observedDays, saleDocumentsOnObservedDays,
      saleDocumentsOnDaysWithoutEvidence: calendar.total - saleDocumentsOnObservedDays,
      saleDocumentsOutsideObservedIntervals: occurrences.filter(at => !hasObservedInterval(at, intervals)).length,
      average: observedDays ? { numerator: saleDocumentsOnObservedDays, denominator: observedDays } : null,
      days,
    };
  });

  return {
    range: { ...range },
    metric: 'PRODUCT_SALE_DOCUMENTS_PER_OBSERVED_DAY' as const,
    coverage: 'NOT_CERTIFIED' as const,
    points,
    unresolvedCandidateShifts: observed.unresolvedCandidateShifts,
  };
}
