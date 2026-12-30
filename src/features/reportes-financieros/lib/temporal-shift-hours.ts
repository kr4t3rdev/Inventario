import type { ObservedShiftReport } from './temporal-shift-intervals';

interface ObservedDay {
  date: string;
  hours: number[];
}

interface ObservedPointHours {
  pointOfSaleId: string;
  milliseconds: number;
  hours: number[];
  days: ObservedDay[];
}

interface ObservedShiftHours extends Omit<ObservedShiftReport, 'points'> {
  timeZone: string;
  points: ObservedPointHours[];
}

const HOUR_MS = 3_600_000;

function localParts(formatter: Intl.DateTimeFormat, instant: number) {
  return Object.fromEntries(
    formatter.formatToParts(new Date(instant)).map((part) => [part.type, part.value]),
  );
}

/**
 * Finds an offset transition before the next predicted wall-clock hour.
 * Assumes no pair of offset transitions reverting within that single hour;
 * supported fixtures use ordinary IANA DST, including half-hour changes.
 */
function firstOffsetChange(
  formatter: Intl.DateTimeFormat, start: number, end: number, offset: string,
): number {
  if (localParts(formatter, end - 1).timeZoneName === offset) return end;
  let low = start;
  let high = end - 1;
  while (high - low > 1) {
    const mid = low + Math.floor((high - low) / 2);
    if (localParts(formatter, mid).timeZoneName === offset) low = mid;
    else high = mid;
  }
  return high;
}

/**
 * Labels normalized shift duration by local civil hour, not business opening
 * or economic activity. Zero means no observed duration, not closed.
 */
export function distributeObservedShiftHours(
  evidence: ObservedShiftReport,
  timeZone: string,
): ObservedShiftHours {
  if (!timeZone?.trim()) throw new RangeError('Zona horaria requerida');
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone, calendar: 'gregory', numberingSystem: 'latn',
    era: 'short', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
    hourCycle: 'h23', timeZoneName: 'longOffset',
  });
  const points = evidence.points.map((point): ObservedPointHours => {
    const byDate = new Map<string, number[]>();
    const hours = Array<number>(24).fill(0);
    let milliseconds = 0;
    for (const interval of point.intervals) {
      let cursor = interval.start.getTime();
      const end = interval.endExclusive.getTime();
      if (!Number.isFinite(cursor) || !Number.isFinite(end) || cursor >= end) {
        throw new RangeError('Intervalo observado inválido');
      }
      while (cursor < end) {
        const parts = localParts(formatter, cursor);
        if (parts.era !== 'AD' || parts.year.length > 4) {
          throw new RangeError('Fecha fuera del calendario admitido');
        }
        const date = `${parts.year.padStart(4, '0')}-${parts.month}-${parts.day}`;
        const hour = Number(parts.hour);
        const wallMs = Number(parts.minute) * 60_000 + Number(parts.second) * 1000
          + ((cursor % 1000) + 1000) % 1000;
        const boundary = Math.min(end, cursor + HOUR_MS - wallMs);
        const next = firstOffsetChange(formatter, cursor, boundary, parts.timeZoneName);
        const duration = next - cursor;
        const day = byDate.get(date) ?? Array<number>(24).fill(0);
        day[hour] += duration;
        hours[hour] += duration;
        byDate.set(date, day);
        milliseconds += duration;
        cursor = next;
      }
    }
    if (milliseconds !== point.milliseconds) throw new RangeError('Duración observada inconsistente');
    return {
      pointOfSaleId: point.pointOfSaleId, milliseconds, hours,
      days: [...byDate.entries()].sort(([a], [b]) => a.localeCompare(b))
        .map(([date, dayHours]) => ({ date, hours: dayHours })),
    };
  });

  return { status: evidence.status, unresolved: evidence.unresolved, timeZone, points };
}
