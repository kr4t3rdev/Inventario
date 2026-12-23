import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getTenantContext } from '@/lib/db/tenant-context';
import { ejecutarJobAnalyticsNocturno, type ResumenJobAnalytics } from '../jobs/analytics-nightly-job';
import { ejecutarAnalyticsPorTenant } from '../jobs/analytics-cron-orchestrator';

vi.mock('../jobs/analytics-nightly-job', () => ({ ejecutarJobAnalyticsNocturno: vi.fn() }));
const exito: ResumenJobAnalytics = {
  estado: 'exito', clientesActualizados: 2, basketParesActualizados: 1,
  cohortesActualizadas: 1, churnClientesActualizados: 2,
  etapas: { historial: 'ok', rfm: 'ok', basket: 'ok', cohortes: 'ok', churn: 'ok' }, errores: [],
};

describe('orquestación cron por tenant', () => {
  beforeEach(() => vi.resetAllMocks());
  afterEach(() => vi.useRealTimers());

  it('propaga contexto por empresa, conserva parcial y continúa ante rechazo sin exponer mensajes', async () => {
    const contextos: string[] = [];
    vi.mocked(ejecutarJobAnalyticsNocturno).mockImplementation(async ({ tenantId }) => {
      contextos.push(getTenantContext()?.tenantId ?? 'sin-contexto');
      if (tenantId === 'b') throw new Error('detalle SQL privado');
      if (tenantId === 'a') return { ...exito, estado: 'parcial', basketParesActualizados: 0,
        etapas: { ...exito.etapas, basket: 'error' }, errores: ['detalle SQL privado'] };
      return exito;
    });
    const r = await ejecutarAnalyticsPorTenant(['a', 'b', 'c', 'c'], Date.now() + 25_000);
    expect(contextos).toEqual(['a', 'b', 'c']);
    expect(getTenantContext()).toBeUndefined();
    expect(r).toMatchObject({ status: 207, clientesActualizados: 4, basketParesActualizados: 1,
      cohortesActualizadas: 2, churnClientesActualizados: 4, resultados: [
        { tenantId: 'a', estado: 'parcial', errores: ['basket'] },
        { tenantId: 'b', estado: 'fallo', errores: ['JOB'] },
        { tenantId: 'c', estado: 'exito', errores: [] },
      ] });
    expect(JSON.stringify(r)).not.toContain('detalle SQL privado');
  });

  it('distingue éxito, total fallido, ocupado y vencimiento del presupuesto', async () => {
    vi.mocked(ejecutarJobAnalyticsNocturno).mockResolvedValue(exito);
    expect(await ejecutarAnalyticsPorTenant([], Date.now() + 1000)).toMatchObject({ status: 200, resultados: [] });
    expect(await ejecutarAnalyticsPorTenant(['a'], Date.now() + 1000)).toMatchObject({ status: 200 });
    vi.mocked(ejecutarJobAnalyticsNocturno).mockRejectedValueOnce(new Error('fallo'));
    expect(await ejecutarAnalyticsPorTenant(['a'], Date.now() + 1000)).toMatchObject({ status: 500 });
    vi.mocked(ejecutarJobAnalyticsNocturno).mockResolvedValueOnce({ ...exito, estado: 'ocupado', clientesActualizados: 0 });
    expect(await ejecutarAnalyticsPorTenant(['a'], Date.now() + 1000)).toMatchObject({ status: 503 });
    vi.clearAllMocks();
    expect(await ejecutarAnalyticsPorTenant(['a', 'b'], Date.now() - 1)).toMatchObject({ status: 503,
      resultados: [{ tenantId: 'a', estado: 'omitido' }, { tenantId: 'b', estado: 'omitido' }] });
    expect(ejecutarJobAnalyticsNocturno).not.toHaveBeenCalled();
  });

  it('no inicia otra empresa cuando el presupuesto se agota después de confirmar una', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-12T12:00:00Z'));
    const deadline = Date.now() + 1000;
    vi.mocked(ejecutarJobAnalyticsNocturno).mockImplementation(async () => {
      vi.setSystemTime(new Date(deadline + 1));
      return exito;
    });
    expect(await ejecutarAnalyticsPorTenant(['a', 'b'], deadline)).toMatchObject({ status: 207,
      clientesActualizados: 2, resultados: [{ tenantId: 'a', estado: 'exito' }, { tenantId: 'b', estado: 'omitido' }] });
    expect(ejecutarJobAnalyticsNocturno).toHaveBeenCalledTimes(1);
  });
});
