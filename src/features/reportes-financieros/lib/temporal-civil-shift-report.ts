import type { TemporalCalendarRange } from './temporal-calendar-report';
import { buildTemporalCivilWindow } from './temporal-civil-window';
import { distributeObservedShiftHours } from './temporal-shift-hours';
import type { ObservedShiftReport } from './temporal-shift-intervals';

/**
 * Recuts observed shift evidence to the requested civil date labels.
 * Observed duration is not certified business opening, and absence of
 * observations must remain UNKNOWN, never a closed business schedule.
 */
export function assembleCivilObservedShiftReport(
  evidence: ObservedShiftReport,
  range: Readonly<TemporalCalendarRange>,
) {
  const window = buildTemporalCivilWindow(range);
  const distributed = distributeObservedShiftHours(evidence, range.timeZone);
  const points = distributed.points.flatMap((point) => {
    const days = point.days.filter(({ date }) => window.containsCivilDate(date));
    if (!days.length) return [];
    const hours = Array<number>(24).fill(0);
    for (const day of days) {
      day.hours.forEach((duration, hour) => { hours[hour] += duration; });
    }
    return [{
      pointOfSaleId: point.pointOfSaleId, hours, days,
      milliseconds: hours.reduce((sum, duration) => sum + duration, 0),
    }];
  });
  return {
    range: { ...range },
    status: points.length ? 'OBSERVED_INTERVALS' as const : 'UNKNOWN' as const,
    coverage: 'NOT_CERTIFIED' as const,
    points,
    unresolvedCandidateShifts: {
      scope: 'QUERY_ENVELOPE_NOT_CIVIL_PERIOD' as const,
      shifts: evidence.unresolved,
    },
  };
}
