import { beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('@/lib/server-actions/get-current-user');
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
const db = vi.hoisted(() => ({
  cliente: { count: vi.fn() },
  clienteAnalytics: { groupBy: vi.fn(), count: vi.fn(), aggregate: vi.fn() },
  clienteLealtad: { count: vi.fn(), aggregate: vi.fn() },
  $queryRaw: vi.fn(),
}));
vi.mock('@/lib/prisma', () => ({ prisma: db }));
import { getCurrentUser } from '@/lib/server-actions/get-current-user';
import { getSegmentoDistribucionAction, getFidelizacionKPIsAction } from '../actions';
import { getRFMDistribucionAction, getFidelizacionKPIsAction as getDashboardKPIs } from '@/features/fidelizacion-dashboard/actions';

describe('lecturas de RFM y KPI netos', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(getCurrentUser).mockResolvedValue({ userId: 'u', tenantId: 'a', role: 'manager', tenantRole: 'manager',
      isActive: true, planFeatures: { 'cliente-analytics': true, 'fidelizacion-dashboard': true }, permissions: new Set() } as never);
    db.clienteAnalytics.groupBy.mockResolvedValue([{ segmentoRfm: 'Loyal', _count: { segmentoRfm: 2 } }]);
    db.clienteAnalytics.count.mockImplementation(async ({ where }) => where.totalCompras?.gte === 2 ? 1 : where.diasDesdeUltima ? 0 : 2);
    db.cliente.count.mockResolvedValue(99);
    db.clienteLealtad.count.mockResolvedValue(0);
    db.clienteLealtad.aggregate.mockResolvedValue({ _sum: {} });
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

  it('recompra usa el mismo universo neto de analytics, no los contadores CDP', async () => {
    for (const action of [getFidelizacionKPIsAction, getDashboardKPIs]) {
      expect(await action(undefined)).toMatchObject({ success: true, data: { totalClientes: 2, repeatPurchaseRate: 0.5 } });
    }
    expect(db.cliente.count).not.toHaveBeenCalled();
    expect(db.clienteAnalytics.count).toHaveBeenCalledWith({ where: { tenantId: 'a', totalCompras: { gte: 2 } } });
  });
});
