export interface ObservedShiftSource {
  id: string;
  puntoDeVentaId: string;
  estado: 'ABIERTO' | 'CERRADO';
  tipo: string;
  fechaApertura: Date | null;
  fechaCierre: Date | null;
}

export interface InstantRange {
  start: Date;
  endExclusive: Date;
}

interface ObservedInterval extends InstantRange {
  sources: Array<{ id: string; type: string }>;
}

interface ObservedPoint {
  pointOfSaleId: string;
  milliseconds: number;
  intervals: ObservedInterval[];
}

interface UnresolvedShift {
  id: string;
  pointOfSaleId: string;
  type: string;
  reason: 'NOT_CLOSED' | 'INVALID_OR_MISSING_INTERVAL';
}

export interface ObservedShiftReport {
  status: 'OBSERVED_INTERVALS' | 'UNKNOWN';
  points: ObservedPoint[];
  unresolved: UnresolvedShift[];
}

function epoch(value: Date | null): number {
  return value === null ? NaN : value.getTime();
}

/**
 * Union of documented closed shift intervals clipped to an absolute range.
 * This is observed shift evidence only; neither absence nor gaps certify
 * that a business was closed. No inferred closing date or contractual hours.
 */
export function normalizeObservedShiftIntervals(
  shifts: readonly ObservedShiftSource[],
  range: InstantRange,
): ObservedShiftReport {
  const from = epoch(range.start);
  const until = epoch(range.endExclusive);
  if (!Number.isFinite(from) || !Number.isFinite(until) || from >= until) {
    throw new RangeError('Rango de instantes inválido');
  }

  const byPoint = new Map<string, ObservedInterval[]>();
  const unresolved: UnresolvedShift[] = [];
  for (const shift of shifts) {
    const start = epoch(shift.fechaApertura);
    const end = epoch(shift.fechaCierre);
    const identity = { id: shift.id, pointOfSaleId: shift.puntoDeVentaId, type: shift.tipo };
    if (shift.estado !== 'CERRADO') {
      unresolved.push({ ...identity, reason: 'NOT_CLOSED' });
      continue;
    }
    if (!Number.isFinite(start) || !Number.isFinite(end) || start >= end) {
      unresolved.push({ ...identity, reason: 'INVALID_OR_MISSING_INTERVAL' });
      continue;
    }
    const clippedStart = Math.max(start, from);
    const clippedEnd = Math.min(end, until);
    if (clippedStart >= clippedEnd) continue;
    const intervals = byPoint.get(shift.puntoDeVentaId) ?? [];
    intervals.push({
      start: new Date(clippedStart), endExclusive: new Date(clippedEnd),
      sources: [{ id: shift.id, type: shift.tipo }],
    });
    byPoint.set(shift.puntoDeVentaId, intervals);
  }

  const points = [...byPoint.entries()].sort(([a], [b]) => a.localeCompare(b)).map(
    ([pointOfSaleId, entries]): ObservedPoint => {
      entries.sort((a, b) => a.start.getTime() - b.start.getTime()
        || a.sources[0].id.localeCompare(b.sources[0].id));
      const intervals: ObservedInterval[] = [];
      for (const entry of entries) {
        const last = intervals.at(-1);
        if (!last || entry.start > last.endExclusive) {
          intervals.push(entry);
          continue;
        }
        if (entry.endExclusive > last.endExclusive) last.endExclusive = entry.endExclusive;
        last.sources.push(...entry.sources);
      }
      return {
        pointOfSaleId, intervals,
        milliseconds: intervals.reduce(
          (sum, entry) => sum + entry.endExclusive.getTime() - entry.start.getTime(), 0,
        ),
      };
    },
  );
  return { status: points.length ? 'OBSERVED_INTERVALS' : 'UNKNOWN', points, unresolved };
}
