import { bucketTemporalOccurrences } from './temporal-buckets';
import type { TemporalCalendarRange } from './temporal-calendar-report';
import type { InstantRange } from './temporal-shift-intervals';

const DAY_MS = 86_400_000;

export interface TemporalCivilWindow {
  /** Conservative SQL candidate envelope, never the exact civil interval. */
  queryRange: InstantRange;
  containsInstant(instant: Date): boolean;
  /** Membership of an already-observed civil date label, not evidence of opening. */
  containsCivilDate(date: string): boolean;
}

/**
 * Pads UTC date labels by one day each side, covering named IANA zone
 * offsets within a day; exact membership is always checked using ICU's
 * civil date, including skipped/repeated dates. Query bounds are not
 * local-midnight timestamps and must not be used as opening duration.
 */
export function buildTemporalCivilWindow(range: Readonly<TemporalCalendarRange>): TemporalCivilWindow {
  const { start, endExclusive, timeZone } = range;
  // Reuse the established civil-range and explicit-zone validation.
  bucketTemporalOccurrences([], timeZone, start, endExclusive);
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone, calendar: 'gregory', numberingSystem: 'latn',
    era: 'short', year: 'numeric', month: '2-digit', day: '2-digit',
  });
  const containsCivilDate = (date: string) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date.startsWith('0000-')) return false;
    const utc = new Date(`${date}T00:00:00.000Z`);
    return Number.isFinite(utc.getTime()) && utc.toISOString().slice(0, 10) === date
      && date >= start && date < endExclusive;
  };
  return {
    queryRange: {
      start: new Date(Date.parse(`${start}T00:00:00.000Z`) - DAY_MS),
      endExclusive: new Date(Date.parse(`${endExclusive}T00:00:00.000Z`) + DAY_MS),
    },
    containsCivilDate,
    containsInstant(instant) {
      if (!Number.isFinite(instant.getTime())) throw new RangeError('Instante inválido');
      const parts = Object.fromEntries(
        formatter.formatToParts(instant).map((part) => [part.type, part.value]),
      );
      if (parts.era !== 'AD' || parts.year.length > 4) return false;
      return containsCivilDate(`${parts.year.padStart(4, '0')}-${parts.month}-${parts.day}`);
    },
  };
}
