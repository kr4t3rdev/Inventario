import { describe, expect, it, vi } from 'vitest';
import { readTemporalProductFacts, type TemporalProductReaderDb } from '../temporal-product-reader';

const start = new Date('2026-12-03T00:00:00Z');
const endExclusive = new Date('2026-12-04T00:00:00Z');
const inRange = new Date('2026-12-03T14:00:00Z');
const old = new Date('2026-12-01T10:00:00Z');
const range = { start, endExclusive };
const row = (ventaId: string, costoVentaFecha: Date | null) => ({
  ventaId, costoVentaFecha, puntoDeVentaId: 'pv', deletedAt: null,
  ventaPadreId: null, estado: 'FACTURADA', productoId: null,
  items: [{ id: 'item' }],
});
const effective = row('v1', inRange);
const historical = row('old', old);
const undated = row('undated', null);

function fixture() {
  const saleRead = vi.fn().mockResolvedValue([effective]);
  const saleCount = vi.fn().mockResolvedValue(8);
  const returnRead = vi.fn().mockResolvedValue([
    { devolucionId: 'd1', ventaId: 'v1', estado: 'REGISTRADA', createdAt: inRange, venta: effective },
    { devolucionId: 'd2', ventaId: 'old', estado: 'REGISTRADA', createdAt: inRange, venta: historical },
    { devolucionId: 'd3', ventaId: 'undated', estado: 'REGISTRADA', createdAt: inRange, venta: undated },
  ]);
  const db = {
    venta: { findMany: saleRead, count: saleCount }, devolucionVenta: { findMany: returnRead },
  } as unknown as TemporalProductReaderDb;
  return { db, saleRead, saleCount, returnRead };
}

describe('readTemporalProductFacts', () => {
  it('reads effective product documents by documented instant, returns by their own date', async () => {
    const { db, saleRead, saleCount, returnRead } = fixture();
    const result = await readTemporalProductFacts(db, 'tenant', range);
    const eligible = {
      tenantId: 'tenant', ventaPadreId: null, deletedAt: null,
      estado: { in: ['ENTREGADA', 'FACTURADA'] },
      OR: [{ productoId: { not: null } }, { items: { some: {} } }],
    };
    expect(saleRead).toHaveBeenCalledWith(expect.objectContaining({
      where: { ...eligible, costoVentaFecha: { gte: start, lt: endExclusive } },
    }));
    expect(returnRead).toHaveBeenCalledWith(expect.objectContaining({
      where: { tenantId: 'tenant', estado: 'REGISTRADA', createdAt: { gte: start, lt: endExclusive }, venta: eligible },
    }));
    expect(saleCount).toHaveBeenCalledWith({ where: { ...eligible, costoVentaFecha: null } });
    expect(result.facts.map(({ kind, id }) => [kind, id])).toEqual([
      ['SALE', 'v1'], ['RETURN', 'd1'], ['RETURN', 'd2'], ['RETURN', 'd3'],
    ]);
    expect(result.undatedSaleDocumentsTenantWide).toBe(8);
    expect(result.unresolved).toEqual([
      { kind: 'SALE', id: 'undated', saleId: 'undated', reason: 'MISSING_OR_INVALID_INSTANT' },
    ]);
  });

  it('uses a minimal projection and one product-evidence row instead of line multiplication', async () => {
    const { db, saleRead, returnRead } = fixture();
    await readTemporalProductFacts(db, 'tenant', range);
    const projection = saleRead.mock.calls[0][0].select;
    expect(projection.items).toEqual({ take: 1, select: { id: true } });
    expect(projection).not.toHaveProperty('createdAt');
    expect(projection).not.toHaveProperty('total');
    expect(returnRead.mock.calls[0][0].select.venta.select).toEqual(projection);
  });

  it('rejects invalid boundaries before querying', async () => {
    const { db, saleRead, saleCount, returnRead } = fixture();
    await expect(readTemporalProductFacts(db, 'tenant', { start, endExclusive: start })).rejects.toThrow(RangeError);
    expect(saleRead).not.toHaveBeenCalled();
    expect(saleCount).not.toHaveBeenCalled();
    expect(returnRead).not.toHaveBeenCalled();
  });
});
