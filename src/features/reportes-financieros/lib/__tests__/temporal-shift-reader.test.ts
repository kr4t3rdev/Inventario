import { describe, expect, it, vi } from 'vitest';
import { readObservedShiftIntervals, type TemporalShiftReaderDb } from '../temporal-shift-reader';
import type { ObservedShiftSource } from '../temporal-shift-intervals';

const date = (value: string) => new Date(value);
const start = date('2026-12-03T00:00:00Z');
const endExclusive = date('2026-12-04T00:00:00Z');
const range = { start, endExclusive };
const fixture = (rows: ObservedShiftSource[]) => {
  const read = vi.fn().mockResolvedValue(rows);
  const db = { turnoPuntoVenta: { findMany: read } } as unknown as TemporalShiftReaderDb;
  return { db, read };
};
const shift = (overrides: Partial<ObservedShiftSource> = {}): ObservedShiftSource => ({
  id: 't1', puntoDeVentaId: 'pv1', estado: 'CERRADO', tipo: 'NORMAL',
  fechaApertura: date('2026-12-02T22:00:00Z'), fechaCierre: date('2026-12-03T02:00:00Z'),
  ...overrides,
});

describe('readObservedShiftIntervals', () => {
  it('selects overlapping candidates and preserves incomplete evidence without updatedAt', async () => {
    const { db, read } = fixture([
      shift(),
      shift({ id: 't2', tipo: 'AUTO', fechaApertura: date('2026-12-03T01:00:00Z'), fechaCierre: date('2026-12-03T04:00:00Z') }),
      shift({ id: 't3', estado: 'ABIERTO', fechaCierre: null }),
    ]);
    const result = await readObservedShiftIntervals(db, 'tenant', range);
    expect(read).toHaveBeenCalledWith({
      where: {
        tenantId: 'tenant', fechaApertura: { lt: endExclusive },
        OR: [{ fechaCierre: { gt: start } }, { fechaCierre: null }, { estado: 'ABIERTO' }, { fechaApertura: { gte: start } }],
      },
      select: { id: true, puntoDeVentaId: true, estado: true, tipo: true, fechaApertura: true, fechaCierre: true },
    });
    expect(result.status).toBe('OBSERVED_INTERVALS');
    expect(result.points).toEqual([{
      pointOfSaleId: 'pv1', milliseconds: 4 * 3_600_000,
      intervals: [{
        start, endExclusive: date('2026-12-03T04:00:00Z'),
        sources: [{ id: 't1', type: 'NORMAL' }, { id: 't2', type: 'AUTO' }],
      }],
    }]);
    expect(result.unresolved).toEqual([{ id: 't3', pointOfSaleId: 'pv1', type: 'NORMAL', reason: 'NOT_CLOSED' }]);
  });

  it('retains absent or inverted closures as unresolved, not zero opening hours', async () => {
    const { db } = fixture([
      shift({ id: 'no-end', fechaCierre: null }),
      shift({ id: 'inverted', fechaApertura: date('2026-12-03T05:00:00Z'), fechaCierre: date('2026-12-03T04:00:00Z') }),
    ]);
    const result = await readObservedShiftIntervals(db, 'tenant', range);
    expect(result.status).toBe('UNKNOWN');
    expect(result.points).toEqual([]);
    expect(result.unresolved.map(({ id, reason }) => [id, reason])).toEqual([
      ['no-end', 'INVALID_OR_MISSING_INTERVAL'], ['inverted', 'INVALID_OR_MISSING_INTERVAL'],
    ]);
  });

  it('reports UNKNOWN when there are no candidate shifts', async () => {
    const { db } = fixture([]);
    expect(await readObservedShiftIntervals(db, 'tenant', range)).toEqual({
      status: 'UNKNOWN', points: [], unresolved: [],
    });
  });

  it('rejects invalid bounds before reading', async () => {
    const { db, read } = fixture([]);
    await expect(readObservedShiftIntervals(db, 'tenant', { start, endExclusive: start })).rejects.toThrow(RangeError);
    expect(read).not.toHaveBeenCalled();
  });
});
