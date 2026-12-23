import { beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('@/lib/server-actions/get-current-user');
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
const db = vi.hoisted(() => ({
  cliente: { count: vi.fn() },
  clienteAnalytics: { groupBy: vi.fn(), count: vi.fn(), aggregate: vi.fn(), findMany: vi.fn(), findFirst: vi.fn() },
  clienteLealtad: { count: vi.fn(), aggregate: vi.fn() },
  basketAnalysis: { findMany: vi.fn() },
  $queryRaw: vi.fn(),
  $transaction: vi.fn(),
}));
vi.mock('@/lib/prisma', () => ({ prisma: db }));
import { getCurrentUser } from '@/lib/server-actions/get-current-user';
import { getSegmentoDistribucionAction, getFidelizacionKPIsAction, getTopClientesCLVAction, getClientesChurnRiskAction, getClienteAnalyticsAction, getBasketAnalysisAction } from '../actions';
import { getRFMDistribucionAction, getChurnTrendAction, getFidelizacionKPIsAction as getDashboardKPIs } from '@/features/fidelizacion-dashboard/actions';

describe('lecturas de RFM y KPI netos', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    db.$transaction.mockImplementation(async (run) => run(db));
    vi.mocked(getCurrentUser).mockResolvedValue({ userId: 'u', tenantId: 'a', role: 'manager', tenantRole: 'manager',
      isActive: true, planFeatures: { 'cliente-analytics': true, 'fidelizacion-dashboard': true, 'cliente-churn': true, 'cliente-basket': true }, permissions: new Set() } as never);
    db.clienteAnalytics.groupBy.mockResolvedValue([{ segmentoRfm: 'Loyal', _count: { segmentoRfm: 2 } }]);
    db.clienteAnalytics.count.mockImplementation(async ({ where }) =>
      where.totalCompras?.gte === 2 ? 1 : where.diasDesdeUltima ? (where.totalCompras?.gte === 1 ? 1 : 3) : 2);
    db.cliente.count.mockResolvedValue(99);
    db.clienteAnalytics.findMany.mockResolvedValue([]);
    db.clienteLealtad.count.mockResolvedValue(0);
    db.clienteLealtad.aggregate.mockResolvedValue({ _sum: { puntosGanados: 100, puntosCanjeados: 25 }, _count: { _all: 1 } });
    db.clienteAnalytics.aggregate.mockResolvedValue({ _avg: { clv: 70, ticketPromedio: 14000 } });
    db.$queryRaw.mockRejectedValue(new Error('relation cliente_analytics does not exist'));
  });

  it('ambas acciones de distribución usan modelo Prisma válido y el tenant autenticado', async () => {
    for (const action of [getSegmentoDistribucionAction, getRFMDistribucionAction]) {
      expect(await action(undefined)).toMatchObject({ success: true, data: [{ segmento: 'Loyal', count: 2 }] });
    }
    expect(db.clienteAnalytics.groupBy).toHaveBeenCalledTimes(2);
    expect(db.clienteAnalytics.groupBy).toHaveBeenCalledWith(expect.objectContaining({
      by: ['segmentoRfm'], where: { tenantId: 'a', segmentoRfm: { not: null }, cliente: { tenantId: 'a' } },
    }));
    expect(db.$queryRaw).not.toHaveBeenCalled();
  });

  it('CLV y riesgo consultan solo clientes del tenant y DTO sin contacto', async () => {
    expect(await getTopClientesCLVAction({ topN: 10 })).toMatchObject({ success: true });
    expect(db.clienteAnalytics.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { tenantId: 'a', cliente: { tenantId: 'a' }, clv: { not: null } },
      select: { clienteId: true, clv: true, cliente: { select: { nombre: true } } },
    }));
    expect(await getClientesChurnRiskAction({ riesgo: 'alto' })).toMatchObject({ success: true });
    expect(db.clienteAnalytics.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { tenantId: 'a', cliente: { tenantId: 'a' }, probabilidadChurn: { gte: 0.5, lte: 1 } },
      select: { clienteId: true, probabilidadChurn: true, cliente: { select: { nombre: true } } },
    }));
  });

  it('rechaza topN sin límites, riesgo inválido y cliente vacío', async () => {
    expect(await getTopClientesCLVAction({ topN: 1000 })).toMatchObject({ success: false, error: { code: 'VALIDATION_ERROR' } });
    expect(await getClientesChurnRiskAction({ riesgo: 'inventado' })).toMatchObject({ success: false, error: { code: 'VALIDATION_ERROR' } });
    expect(await getClienteAnalyticsAction()).toMatchObject({ success: false, error: { code: 'VALIDATION_ERROR' } });
    expect(db.clienteAnalytics.findMany).not.toHaveBeenCalled();
    expect(db.clienteAnalytics.findFirst).not.toHaveBeenCalled();
  });

  it.each([-1, 0, 101, 1.5, NaN, Infinity, '20'])('rechaza el tamaño de cesta %s sin consultar', async topN => {
    expect(await getBasketAnalysisAction({ topN: topN as number })).toMatchObject({
      success: false, error: { code: 'VALIDATION_ERROR' },
    });
    expect(db.basketAnalysis.findMany).not.toHaveBeenCalled();
  });

  it.each([undefined, 1, 100])('consulta cesta con tamaño acotado %s y tenant correcto', async topN => {
    db.basketAnalysis.findMany.mockResolvedValue([]);
    expect(await getBasketAnalysisAction(topN === undefined ? undefined : { topN })).toMatchObject({ success: true });
    expect(db.basketAnalysis.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { tenantId: 'a' }, take: topN ?? 20 }));
  });

  it('no construye una tendencia histórica desde updatedAt', async () => {
    expect(await getChurnTrendAction()).toMatchObject({ success: false, error: { code: 'FEATURE_DISABLED' } });
    expect(db.$queryRaw).not.toHaveBeenCalled();
  });

  it('recompra usa el mismo universo neto de analytics, no los contadores CDP', async () => {
    const analytics = await getFidelizacionKPIsAction();
    const dashboard = await getDashboardKPIs();
    expect(analytics).toMatchObject({ success: true, data: { totalClientes: 2, repeatPurchaseRate: 0.5,
      churnRate: 0.5, redemptionRate: 0.25, breakage: 75, clvPromedio: 70, clientesConLealtad: 1 } });
    expect(dashboard).toEqual({ success: true, data: { ...(analytics.success && analytics.data), aovPromedio: 14000 } });
    expect(db.clienteLealtad.aggregate).toHaveBeenCalledWith(expect.objectContaining({
      where: { tenantId: 'a', cliente: { tenantId: 'a' }, programa: { tenantId: 'a' } },
    }));
    expect(db.$transaction).toHaveBeenCalledWith(expect.any(Function), { isolationLevel: 'RepeatableRead' });
    expect(db.cliente.count).not.toHaveBeenCalled();
    expect(db.clienteAnalytics.count).toHaveBeenCalledWith({ where: { tenantId: 'a', cliente: { tenantId: 'a' }, totalCompras: { gte: 2 } } });
  });
});
