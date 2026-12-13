import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ejecutarJobAnalyticsNocturno } from '../jobs/analytics-nightly-job';

const db = vi.hoisted(() => ({
  cliente: { findMany: vi.fn() },
  clienteAnalytics: { findMany: vi.fn(), upsert: vi.fn() },
  venta: { findMany: vi.fn() },
  basketAnalysis: { deleteMany: vi.fn(), createMany: vi.fn() },
  $transaction: vi.fn(),
}));
vi.mock('@/lib/prisma', () => ({ prisma: db }));

const venta = (ventaId: string, productos: string[]) => ({
  ventaId, items: productos.map(productoId => ({ productoId })), _count: { items: productos.length }, producto: null,
});

describe('basket nocturno aislado por tenant', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    db.cliente.findMany.mockResolvedValue([]);
    db.clienteAnalytics.findMany.mockResolvedValue([]);
    db.basketAnalysis.deleteMany.mockResolvedValue({ count: 1 });
    db.basketAnalysis.createMany.mockImplementation(async ({ data }) => ({ count: data.length }));
    db.$transaction.mockImplementation(async (callback) => callback({ basketAnalysis: db.basketAnalysis }));
  });

  it('dos empresas calculan denominadores independientes, con estados válidos y sin borradas', async () => {
    db.venta.findMany
      .mockResolvedValueOnce([venta('a1', ['x', 'y']), venta('a2', ['x'])])
      .mockResolvedValueOnce([venta('b1', ['v', 'w']), venta('b2', ['v', 'w']), venta('b3', ['v'])]);
    for (const tenantId of ['empresa-a', 'empresa-b']) {
      const r = await ejecutarJobAnalyticsNocturno({ tenantId });
      expect(r).toMatchObject({ basketParesActualizados: 1, errores: [] });
      expect(db.venta.findMany).toHaveBeenLastCalledWith(expect.objectContaining({
        where: expect.objectContaining({
          tenantId, estado: { in: ['ENTREGADA', 'FACTURADA'] }, deletedAt: null,
          createdAt: { gte: expect.any(Date) },
        }),
      }));
    }
    expect(db.basketAnalysis.createMany).toHaveBeenCalledTimes(2);
    expect(db.$transaction).toHaveBeenCalledTimes(2);
    expect(db.basketAnalysis.createMany.mock.calls.flatMap(([args]) => args.data)).toEqual([
      expect.objectContaining({ tenantId: 'empresa-a', productoA: 'x', productoB: 'y', coocurrencias: 1, soporte: 0.5, confianza: 1, levantamiento: 1 }),
      expect.objectContaining({ tenantId: 'empresa-b', productoA: 'v', productoB: 'w', coocurrencias: 2, soporte: 0.6667, confianza: 1, levantamiento: 1 }),
    ]);
  });

  it.each([undefined, '', '  '])('rechaza tenant ausente o vacío (%s) antes de consultar', async (tenantId) => {
    db.venta.findMany.mockResolvedValue([]);
    const r = await ejecutarJobAnalyticsNocturno({ tenantId } as { tenantId: string });
    expect(r.errores).toEqual([expect.stringMatching(/tenant/i)]);
    expect(db.cliente.findMany).not.toHaveBeenCalled();
    expect(db.venta.findMany).not.toHaveBeenCalled();
    expect(db.$transaction).not.toHaveBeenCalled();
    expect(db.clienteAnalytics.findMany).not.toHaveBeenCalled();
  });

  it('no oculta fallo al persistir un par', async () => {
    db.venta.findMany.mockResolvedValue([venta('a', ['x', 'y'])]);
    db.basketAnalysis.deleteMany.mockRejectedValue(new Error('fallo escritura'));
    const r = await ejecutarJobAnalyticsNocturno({ tenantId: 'empresa-a' });
    expect(r.errores).toEqual([expect.stringContaining('fallo escritura')]);
    expect(r.basketParesActualizados).toBe(0);
  });

  it('reemplaza solo el snapshot del tenant, incluso si ya no tiene pares', async () => {
    db.venta.findMany.mockResolvedValue([]);
    const r = await ejecutarJobAnalyticsNocturno({ tenantId: 'empresa-a' });
    expect(r).toMatchObject({ basketParesActualizados: 0, errores: [] });
    expect(db.$transaction).toHaveBeenCalledTimes(1);
    expect(db.basketAnalysis.deleteMany).toHaveBeenCalledWith({ where: { tenantId: 'empresa-a' } });
    expect(db.basketAnalysis.createMany).not.toHaveBeenCalled();
  });

  it('reporta el fallo del snapshot transaccional', async () => {
    db.venta.findMany.mockResolvedValue([venta('a', ['x', 'y'])]);
    db.basketAnalysis.createMany.mockRejectedValue(new Error('fallo snapshot'));
    const r = await ejecutarJobAnalyticsNocturno({ tenantId: 'empresa-a' });
    expect(r).toMatchObject({ basketParesActualizados: 0, errores: [expect.stringContaining('fallo snapshot')] });
    expect(db.$transaction).toHaveBeenCalledTimes(1);
  });

  it('propaga error de persistencia RFM, sin fingir éxito', async () => {
    db.cliente.findMany.mockResolvedValue([{ clienteId: 'cliente-a', tenantId: 'empresa-a', cantidadCompras: 1, totalComprado: 100, ultimaCompra: new Date() }]);
    db.clienteAnalytics.upsert.mockRejectedValue(new Error('fallo RFM'));
    db.venta.findMany.mockResolvedValue([]);
    expect(await ejecutarJobAnalyticsNocturno({ tenantId: 'empresa-a' })).toMatchObject({ errores: [expect.stringContaining('fallo RFM')] });
  });
});
