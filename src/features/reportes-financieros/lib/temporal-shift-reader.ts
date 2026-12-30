import type { Prisma } from '@/generated/prisma/client';
import { normalizeObservedShiftIntervals, type InstantRange } from './temporal-shift-intervals';

export type TemporalShiftReaderDb = Pick<Prisma.TransactionClient, 'turnoPuntoVenta'>;

/**
 * Reads candidate shift evidence for an absolute range. Caller supplies the
 * existing tenant scope and consistent transaction snapshot. Incomplete
 * candidates remain unresolved rather than acquiring an inferred end.
 */
export async function readObservedShiftIntervals(
  db: TemporalShiftReaderDb,
  tenantId: string,
  range: InstantRange,
) {
  const { start, endExclusive } = range;
  if (!Number.isFinite(start.getTime()) || !Number.isFinite(endExclusive.getTime()) || start >= endExclusive) {
    throw new RangeError('Rango de instantes inválido');
  }
  const shifts = await db.turnoPuntoVenta.findMany({
    where: {
      tenantId, fechaApertura: { lt: endExclusive },
      OR: [
        { fechaCierre: { gt: start } },
        { fechaCierre: null },
        { estado: 'ABIERTO' },
        { fechaApertura: { gte: start } },
      ],
    },
    select: {
      id: true, puntoDeVentaId: true, estado: true, tipo: true,
      fechaApertura: true, fechaCierre: true,
    },
  });
  return normalizeObservedShiftIntervals(shifts, range);
}
