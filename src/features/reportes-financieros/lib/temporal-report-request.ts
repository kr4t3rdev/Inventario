export interface TemporalReportRequest {
  start: string;
  endExclusive: string;
}

/** Civil day labels, not opening intervals or UTC instants of operations. */
const DAY_MS = 86_400_000;
export const MAX_TEMPORAL_REPORT_DAYS = 365;

function civilOrdinal(value: unknown): [string, number] {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000-')) {
    throw new RangeError('Fecha civil inválida');
  }
  const date = new Date(value + 'T00:00:00.000Z');
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
    throw new RangeError('Fecha civil inválida');
  }
  return [value, date.getTime() / DAY_MS];
}

/** Validate only the implemented bounded civil date filter.
 * Accounting timezone and report scope belong to the established server context.
 */
export function parseTemporalReportRequest(input: unknown): TemporalReportRequest {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    throw new RangeError('Solicitud de reporte inválida');
  }
  const keys = Reflect.ownKeys(input);
  if (keys.length !== 2 || !keys.includes('start') || !keys.includes('endExclusive')) {
    throw new RangeError('Solicitud de reporte inválida');
  }
  const request = input as Record<string, unknown>;
  const [start, startDay] = civilOrdinal(request.start);
  const [endExclusive, endDay] = civilOrdinal(request.endExclusive);
  if (endDay <= startDay || endDay - startDay > MAX_TEMPORAL_REPORT_DAYS) {
    throw new RangeError('Rango civil inválido o superior a 365 días');
  }
  return { start, endExclusive };
}
