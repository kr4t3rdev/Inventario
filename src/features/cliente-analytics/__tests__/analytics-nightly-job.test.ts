import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ejecutarJobAnalyticsNocturno } from '../jobs/analytics-nightly-job';

const db = vi.hoisted(() => ({
  cliente: { findMany: vi.fn() },
  clienteAnalytics: { findMany: vi.fn() },
  venta: { findMany: vi.fn() },
  basketAnalysis: { upsert: vi.fn() },
}));
vi.mock('@/lib/prisma', () => ({ prisma: db }));

const venta = (ventaId: string, productos: string[]) => ({
  ventaId, items: productos.map(productoId => ({ productoId })),
});

describe('basket nocturno aislado por tenant', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    db.cliente.findMany.mockResolvedValue([]);
    db.clienteAnalytics.findMany.mockResolvedValue([]);
    db.basketAnalysis.upsert.mockResolvedValue({});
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
    expect(db.basketAnalysis.upsert).toHaveBeenCalledTimes(2);
    expect(db.basketAnalysis.upsert.mock.calls.map(([args]) => args.create)).toEqual([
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
    expect(db.basketAnalysis.upsert).not.toHaveBeenCalled();
    expect(db.clienteAnalytics.findMany).not.toHaveBeenCalled();
  });

  it('no oculta fallo al persistir un par', async () => {
    db.venta.findMany.mockResolvedValue([venta('a', ['x', 'y'])]);
    db.basketAnalysis.upsert.mockRejectedValue(new Error('fallo escritura'));
    const r = await ejecutarJobAnalyticsNocturno({ tenantId: 'empresa-a' });
    expect(r.errores).toEqual([expect.stringContaining('fallo escritura')]);
    expect(r.basketParesActualizados).toBe(0);
  });
});
