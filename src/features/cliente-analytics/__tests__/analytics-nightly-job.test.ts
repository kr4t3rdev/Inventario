import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ejecutarJobAnalyticsNocturno } from '../jobs/analytics-nightly-job';

const db = vi.hoisted(() => ({
  cliente: { findMany: vi.fn() },
  clienteAnalytics: { findMany: vi.fn(), upsert: vi.fn(), updateMany: vi.fn(), update: vi.fn() },
  venta: { findMany: vi.fn() },
  basketAnalysis: { deleteMany: vi.fn(), createMany: vi.fn() },
  clienteLealtad: { findMany: vi.fn() },
  cuponUso: { groupBy: vi.fn() },
  progresoMision: { groupBy: vi.fn() },
  cohorteAnalytics: { deleteMany: vi.fn(), createMany: vi.fn() },
  $queryRaw: vi.fn(),
  $executeRawUnsafe: vi.fn(),
  $transaction: vi.fn(),
}));
vi.mock('@/lib/prisma', () => ({ prisma: db }));

const venta = (ventaId: string, productos: string[]) => ({
  ventaId, total: productos.length * 200, devoluciones: [],
  items: productos.map((productoId, i) => ({ id: ventaId + '-' + i, productoId, cantidad: 1 })),
  _count: { items: productos.length }, producto: null,
});

describe('basket nocturno aislado por tenant', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    db.$queryRaw.mockResolvedValue([{ locked: true }]);
    db.$executeRawUnsafe.mockResolvedValue(0);
    db.cliente.findMany.mockResolvedValue([]);
    db.clienteAnalytics.findMany.mockResolvedValue([]);
    db.clienteLealtad.findMany.mockResolvedValue([]);
    db.cuponUso.groupBy.mockResolvedValue([]);
    db.progresoMision.groupBy.mockResolvedValue([]);
    db.cohorteAnalytics.deleteMany.mockResolvedValue({ count: 0 });
    db.cohorteAnalytics.createMany.mockImplementation(async ({ data }) => ({ count: data.length }));
    db.basketAnalysis.deleteMany.mockResolvedValue({ count: 1 });
    db.basketAnalysis.createMany.mockImplementation(async ({ data }) => ({ count: data.length }));
    db.$transaction.mockImplementation(async (callback) => callback(db));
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
          OR: [
            { costoVentaFecha: { gte: expect.any(Date), lte: expect.any(Date) } },
            { costoVentaFecha: null, createdAt: { gte: expect.any(Date), lte: expect.any(Date) } },
          ],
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
});

describe('RFM y CLV desde ventas netas reales', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    db.$queryRaw.mockResolvedValue([{ locked: true }]);
    db.$executeRawUnsafe.mockResolvedValue(0);
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-12T12:00:00Z'));
    db.venta.findMany.mockResolvedValue([]);
    db.clienteAnalytics.findMany.mockResolvedValue([]);
    db.clienteLealtad.findMany.mockResolvedValue([]);
    db.cuponUso.groupBy.mockResolvedValue([]);
    db.progresoMision.groupBy.mockResolvedValue([]);
    db.cohorteAnalytics.deleteMany.mockResolvedValue({ count: 0 });
    db.cohorteAnalytics.createMany.mockImplementation(async ({ data }) => ({ count: data.length }));
    db.clienteAnalytics.upsert.mockResolvedValue({});
    db.clienteAnalytics.updateMany.mockResolvedValue({ count: 1 });
    db.basketAnalysis.deleteMany.mockResolvedValue({ count: 0 });
    db.$transaction.mockImplementation(async (callback) => callback(db));
  });
  afterEach(() => vi.useRealTimers());

  it('ignora contadores CDP obsoletos, usa primera venta y resta devoluciones registradas', async () => {
    const fecha = new Date('2026-12-07T12:00:00Z');
    db.cliente.findMany.mockResolvedValue([{
      clienteId: 'cliente-a', tenantId: 'empresa-a', cantidadCompras: 99, totalComprado: 999999, ultimaCompra: fecha,
      Venta: [
        { total: 10000, costoVentaFecha: new Date('2025-12-12T12:00:00Z'), createdAt: new Date('2025-12-01'), items: [], devoluciones: [{ total: 2000, items: [] }] },
        { total: 20000, costoVentaFecha: null, createdAt: fecha, items: [], devoluciones: [] },
        { total: 5000, costoVentaFecha: fecha, createdAt: fecha, items: [], devoluciones: [{ total: 5000, items: [] }] },
      ],
    }]);
    expect(await ejecutarJobAnalyticsNocturno({ tenantId: 'empresa-a' })).toMatchObject({ clientesActualizados: 1, errores: [] });
    expect(db.cliente.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ tenantId: 'empresa-a' }),
      select: expect.objectContaining({ Venta: expect.objectContaining({
        where: expect.objectContaining({ tenantId: 'empresa-a', estado: { in: ['ENTREGADA', 'FACTURADA'] }, deletedAt: null }),
        select: expect.objectContaining({ devoluciones: expect.objectContaining({
          where: expect.objectContaining({ tenantId: 'empresa-a', estado: 'REGISTRADA' }),
        }) }),
      }) }),
    }));
    const data = expect.objectContaining({ ultimaCompra: fecha, diasDesdeUltima: 5, totalCompras: 2, totalGastado: 28000,
      ticketPromedio: 14000, clv: 70, clvProyectado: 70, cohorteAdquisicion: '2025-Q4', repeatPurchaseRate: 0.5 });
    expect(db.clienteAnalytics.upsert).toHaveBeenCalledWith(expect.objectContaining({ create: data, update: data }));
  });

  it('no cuenta compras agotadas de neto cero o con transporte retenido', async () => {
    const fecha = new Date('2026-12-07T12:00:00Z');
    db.cliente.findMany.mockResolvedValue([{ clienteId: 'cliente-a', Venta: [
      { total: 1000, createdAt: fecha, items: [], devoluciones: [] },
      { total: 0, createdAt: fecha, items: [{ id: 'libre', cantidad: 1 }],
        devoluciones: [{ total: 0, items: [{ ventaItemId: 'libre', cantidad: 1 }] }] },
      { total: 120, createdAt: fecha, items: [{ id: 'transporte', cantidad: 2 }],
        devoluciones: [{ total: 100, items: [{ ventaItemId: 'transporte', cantidad: 2 }] }] },
      { total: 300, createdAt: fecha, items: [{ id: 'parcial', cantidad: 3 }],
        devoluciones: [{ total: 100, items: [{ ventaItemId: 'parcial', cantidad: 1 }] }] },
    ] }]);
    expect(await ejecutarJobAnalyticsNocturno({ tenantId: 'empresa-a' })).toMatchObject({ errores: [] });
    expect(db.clienteAnalytics.upsert).toHaveBeenCalledWith(expect.objectContaining({
      update: expect.objectContaining({ totalCompras: 2, totalGastado: 1200, ticketPromedio: 600 }),
    }));
  });

  it('limpia las métricas derivadas si ya no quedan compras efectivas', async () => {
    db.cliente.findMany.mockResolvedValue([{ clienteId: 'cliente-a', tenantId: 'empresa-a', Venta: [] }]);
    expect(await ejecutarJobAnalyticsNocturno({ tenantId: 'empresa-a' })).toMatchObject({ clientesActualizados: 1, errores: [] });
    expect(db.clienteAnalytics.updateMany).toHaveBeenCalledWith({
      where: { tenantId: 'empresa-a', clienteId: 'cliente-a' },
      data: expect.objectContaining({ totalCompras: 0, totalGastado: 0, clv: null, ticketPromedio: null, segmentoRfm: null, probabilidadChurn: null }),
    });
  });

  it('propaga error de persistencia, sin fingir éxito', async () => {
    db.cliente.findMany.mockResolvedValue([{ clienteId: 'cliente-a', tenantId: 'empresa-a', Venta: [{ total: 100, costoVentaFecha: null, createdAt: new Date('2026-12-01'), items: [], devoluciones: [] }] }]);
    db.clienteAnalytics.upsert.mockRejectedValue(new Error('fallo RFM'));
    expect(await ejecutarJobAnalyticsNocturno({ tenantId: 'empresa-a' })).toMatchObject({ errores: [expect.stringContaining('fallo RFM')] });
  });

  it('persiste una cohorte agregada con clave no nula y montos en unidades mayores', async () => {
    db.cliente.findMany.mockResolvedValue([
      { clienteId: 'a', Venta: [{ total: 12500, createdAt: new Date('2026-01-10'), items: [], devoluciones: [] }] },
      { clienteId: 'b', Venta: [{ total: 7500, createdAt: new Date('2026-02-10'), items: [], devoluciones: [] }] },
    ]);
    db.cohorteAnalytics.createMany.mockResolvedValue({ count: 1 });
    const r = await ejecutarJobAnalyticsNocturno({ tenantId: 'empresa-a' });
    expect(r).toMatchObject({ cohortesActualizadas: 1, errores: [] });
    expect(db.cohorteAnalytics.deleteMany).toHaveBeenCalledWith({ where: { tenantId: 'empresa-a' } });
    expect(db.cohorteAnalytics.createMany).toHaveBeenCalledWith({ data: [expect.objectContaining({
      tenantId: 'empresa-a', periodo: '2026-Q1', canalAdquisicion: 'TODOS', totalClientes: 2, ltvPromedio: 100, aovPromedio: 100,
    })] });
  });

  it('churn usa compras y gasto recientes reales, no ceros ficticios y engagement real', async () => {
    const fecha = new Date('2026-10-28T12:00:00Z');
    db.cliente.findMany.mockResolvedValue([{ clienteId: 'a', Venta: [
      { total: 10000, createdAt: fecha, items: [], devoluciones: [] },
      { total: 20000, createdAt: new Date('2026-10-20T12:00:00Z'), items: [], devoluciones: [] },
    ] }]);
    db.clienteAnalytics.findMany.mockResolvedValue([{ analyticsId: 'ana-a', clienteId: 'a', diasDesdeUltima: 45, totalCompras: 2, totalGastado: 30000, ticketPromedio: 15000 }]);
    db.clienteLealtad.findMany.mockResolvedValue([{ clienteId: 'a', puntosGanados: 20, tierActual: 'Bronce' }]);
    db.cuponUso.groupBy.mockResolvedValue([]);
    db.progresoMision.groupBy.mockResolvedValue([]);
    expect(await ejecutarJobAnalyticsNocturno({ tenantId: 'empresa-a' })).toMatchObject({ errores: [] });
    expect(db.clienteAnalytics.update).toHaveBeenCalledWith({
      where: { tenantId: 'empresa-a', clienteId: 'a' },
      data: { probabilidadChurn: 0.55, senalesChurn: [
        expect.objectContaining({ senal: 'disminucion_frecuencia' }),
        expect.objectContaining({ senal: 'disminucion_gasto' }),
      ] },
    });
  });

  it('conserva contadores confirmados y continúa cohortes/churn cuando falla basket', async () => {
    db.cliente.findMany.mockResolvedValue([{ clienteId: 'a', Venta: [
      { total: 10000, createdAt: new Date('2026-12-01'), items: [], devoluciones: [] },
    ] }]);
    db.basketAnalysis.deleteMany.mockRejectedValue(new Error('fallo basket'));
    const r = await ejecutarJobAnalyticsNocturno({ tenantId: 'empresa-a' });
    expect(r).toMatchObject({ estado: 'parcial', clientesActualizados: 1, basketParesActualizados: 0,
      cohortesActualizadas: 1, churnClientesActualizados: 1,
      etapas: { historial: 'ok', rfm: 'ok', basket: 'error', cohortes: 'ok', churn: 'ok' },
      errores: [expect.stringContaining('fallo basket')] });
  });

  it('si falla el historial, procesa basket sin borrar cohortes ni tocar perfiles', async () => {
    db.cliente.findMany.mockRejectedValue(new Error('fallo historial'));
    const r = await ejecutarJobAnalyticsNocturno({ tenantId: 'empresa-a' });
    expect(r).toMatchObject({ estado: 'parcial', etapas: {
      historial: 'error', rfm: 'omitida', basket: 'ok', cohortes: 'omitida', churn: 'omitida',
    } });
    expect(db.cohorteAnalytics.deleteMany).not.toHaveBeenCalled();
    expect(db.clienteAnalytics.upsert).not.toHaveBeenCalled();
  });

  it('no lee ni escribe si otra corrida tiene el lock de la empresa', async () => {
    db.$queryRaw.mockResolvedValue([{ locked: false }]);
    db.cliente.findMany.mockResolvedValue([]);
    const r = await ejecutarJobAnalyticsNocturno({ tenantId: 'empresa-a' });
    expect(r).toMatchObject({ estado: 'ocupado', clientesActualizados: 0, basketParesActualizados: 0 });
    expect(db.cliente.findMany).not.toHaveBeenCalled();
    expect(db.venta.findMany).not.toHaveBeenCalled();
    expect(db.basketAnalysis.deleteMany).not.toHaveBeenCalled();
  });

  it('si falla el commit, no informa como confirmados los contadores tentativos', async () => {
    db.$transaction.mockImplementation(async callback => { await callback(db); throw new Error('fallo commit'); });
    db.cliente.findMany.mockResolvedValue([]);
    const r = await ejecutarJobAnalyticsNocturno({ tenantId: 'empresa-a' });
    expect(r).toMatchObject({ estado: 'fallo', clientesActualizados: 0, basketParesActualizados: 0,
      cohortesActualizadas: 0, churnClientesActualizados: 0, errores: [expect.stringContaining('fallo commit')] });
  });

  it('la corrida tiene una única fotografía consistente y timeout explícito', async () => {
    db.cliente.findMany.mockResolvedValue([]);
    expect(await ejecutarJobAnalyticsNocturno({ tenantId: 'empresa-a' })).toMatchObject({ estado: 'exito' });
    expect(db.$transaction).toHaveBeenCalledOnce();
    expect(db.$transaction).toHaveBeenCalledWith(expect.any(Function),
      { maxWait: 2000, timeout: 30_000, isolationLevel: 'RepeatableRead' });
  });
});
