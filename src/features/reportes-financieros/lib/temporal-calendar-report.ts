import { bucketTemporalOccurrences } from './temporal-buckets';

export interface TemporalCalendarRange {
  start: string;
  endExclusive: string;
  timeZone: string;
}

interface HourCount {
  hour: number;
  count: number;
}

export interface TemporalCalendarReport {
  range: TemporalCalendarRange;
  metric: 'OBSERVED_OCCURRENCES';
  dayScope: 'OBSERVED_DATES_ONLY';
  opening: 'NOT_EVALUATED';
  total: number;
  hours: HourCount[];
  weekdayHours: Array<{ weekday: number; hours: HourCount[] }>;
  days: Array<{ date: string; count: number }>;
}

const rowsByHour = (counts: readonly number[]): HourCount[] =>
  counts.map((count, hour) => ({ hour, count }));

/** Formats a pure calendar result for display; no sale or opening eligibility is inferred. */
export function buildTemporalCalendarReport(
  occurrences: readonly Date[],
  range: Readonly<TemporalCalendarRange>,
): TemporalCalendarReport {
  const { start, endExclusive, timeZone } = range;
  const buckets = bucketTemporalOccurrences(occurrences, timeZone, start, endExclusive);

  return {
    range: { start, endExclusive, timeZone },
    metric: 'OBSERVED_OCCURRENCES',
    dayScope: 'OBSERVED_DATES_ONLY',
    opening: 'NOT_EVALUATED',
    total: buckets.total,
    hours: rowsByHour(buckets.hours),
    weekdayHours: buckets.weekdayHours.map((counts, weekday) => ({
      weekday, hours: rowsByHour(counts),
    })),
    days: buckets.days,
  };
}
