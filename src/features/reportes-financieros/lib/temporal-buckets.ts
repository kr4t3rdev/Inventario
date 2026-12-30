export interface TemporalBuckets {
  total: number;
  hours: number[];
  /** Sunday=0; wall-clock hours 0..23, repeated hours keep both occurrences. */
  weekdayHours: number[][];
  /** Only observed civil dates; absence does not imply that the store closed. */
  days: Array<{ date: string; count: number }>;
}

function assertCivilDate(value: string): void {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000-')) {
    throw new RangeError('Fecha civil inválida');
  }
  const utc = new Date(`${value}T00:00:00.000Z`);
  if (!Number.isFinite(utc.getTime()) || utc.toISOString().slice(0, 10) !== value) {
    throw new RangeError('Fecha civil inválida');
  }
}

/**
 * @description Groups already-selected occurrences by local calendar, not process time.
 * This primitive does not determine eligibility, opening, financial values or SQL bounds.
 * The range is civil [start, endExclusive), at the caller's explicit IANA timezone.
 */
export function bucketTemporalOccurrences(
  occurrences: readonly Date[],
  timeZone: string,
  start: string,
  endExclusive: string,
): TemporalBuckets {
  assertCivilDate(start);
  assertCivilDate(endExclusive);
  if (start >= endExclusive) throw new RangeError('Rango civil inválido');
  if (!timeZone?.trim()) throw new RangeError('Zona horaria requerida');

  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone, calendar: 'gregory', numberingSystem: 'latn',
    era: 'short', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', hourCycle: 'h23',
  });
  const hours = Array<number>(24).fill(0);
  const weekdayHours = Array.from({ length: 7 }, () => Array<number>(24).fill(0));
  const days = new Map<string, number>();
  let total = 0;

  for (const occurrence of occurrences) {
    if (!Number.isFinite(occurrence.getTime())) throw new RangeError('Instante inválido');
    const parts = Object.fromEntries(
      formatter.formatToParts(occurrence).map((part) => [part.type, part.value]),
    );
    if (parts.era !== 'AD' || parts.year.length > 4) {
      throw new RangeError('Fecha de ocurrencia fuera del calendario admitido');
    }
    const date = `${parts.year.padStart(4, '0')}-${parts.month}-${parts.day}`;
    if (date < start || date >= endExclusive) continue;

    const hour = Number(parts.hour);
    const weekday = new Date(`${date}T00:00:00.000Z`).getUTCDay();
    hours[hour] += 1;
    weekdayHours[weekday][hour] += 1;
    days.set(date, (days.get(date) ?? 0) + 1);
    total += 1;
  }

  return {
    total, hours, weekdayHours,
    days: [...days].sort(([a], [b]) => a.localeCompare(b))
      .map(([date, count]) => ({ date, count })),
  };
}
