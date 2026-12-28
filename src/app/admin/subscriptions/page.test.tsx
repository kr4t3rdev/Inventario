import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const getAdminSubscriptionRevenueActionMock = vi.fn();

vi.mock('@/features/admin', () => ({
  getAdminSubscriptionRevenueAction: (...args: unknown[]) => getAdminSubscriptionRevenueActionMock(...args),
}));

import SubscriptionsRevenuePage from './page';

const revenueFixture = {
  mrr: 1200,
  arr: 14400,
  revenueByPlan: [],
  activeLicenses: 3,
  inactiveLicenses: 1,
  avgRevenuePerTenant: 400,
  churnRate: 0,
  ltv: 1200,
  licenseHistory: [
    { mes: '2026-05', nuevasLicencias: 1, renovaciones: 0, ingresos: 400, mrr: 400, licenciasActivas: 1 },
    { mes: '2026-06', nuevasLicencias: 2, renovaciones: 0, ingresos: 800, mrr: 1200, licenciasActivas: 3 },
  ],
  comparison: {
    mrrChange: 800,
    mrrChangePercent: 200,
    revenueChange: 400,
    revenueChangePercent: 100,
    licensesChange: 2,
  },
  dateRange: {
    start: '2026-01-01T00:00:00.000Z',
    end: '2026-06-30T23:59:59.000Z',
    months: 6,
  },
  projectedRevenue: {
    fromExpiring: 400,
    fromNew: 1,
    expiringCount: 1,
  },
};

describe('/admin/subscriptions page', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('muestra un estado de error cuando la action falla en vez de quedarse cargando para siempre', async () => {
    getAdminSubscriptionRevenueActionMock.mockResolvedValue({
      success: false,
      error: { message: 'Error interno del servidor' },
    });

    render(<SubscriptionsRevenuePage />);

    await waitFor(() => {
      expect(screen.getByText('No se pudo cargar revenue de suscripciones')).toBeInTheDocument();
    });

    expect(screen.getByText('Error interno del servidor')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reintentar' })).toBeInTheDocument();
  });

  it('distingue precios del plan y conteos del mes de los cobros proyectados no acreditados', async () => {
    getAdminSubscriptionRevenueActionMock.mockResolvedValue({ success: true, data: revenueFixture });
    render(<SubscriptionsRevenuePage />);
    await waitFor(() => expect(screen.getByText('Revenue de Suscripciones')).toBeInTheDocument());
    const projection = within(screen.getByText('Estimación de licencias del mes actual').closest('[data-slot="card"]') as HTMLElement);
    expect(projection.getByText('Vencimientos hasta fin del mes actual según la consulta')).toBeInTheDocument();
    expect(projection.getByText('Suma de precios de plan de licencias por vencer')).toBeInTheDocument();
    expect(projection.getByText('USD 400')).toBeInTheDocument();
    expect(projection.getByText('Nuevas licencias registradas este mes')).toBeInTheDocument();
    expect(projection.getAllByText('1')).toHaveLength(2);
    expect(projection.getByText('Total de cobros proyectado')).toBeInTheDocument();
    expect(projection.getByText('No disponible')).toBeInTheDocument();
    expect(projection.getByText(/la fuente no acredita cobros ni una valoración de nuevas licencias/i)).toBeInTheDocument();
    expect(projection.queryByText('Próximos 30 días')).not.toBeInTheDocument();
    expect(projection.queryByText('Ingreso total proyectado')).not.toBeInTheDocument();
  });

  it('identifica KPIs de precios USD, registros y proxies sin atribuir pagos o clientes únicos', async () => {
    getAdminSubscriptionRevenueActionMock.mockResolvedValueOnce({ success: true, data: revenueFixture });
    render(<SubscriptionsRevenuePage />);
    await waitFor(() => expect(screen.getByText('Revenue de Suscripciones')).toBeInTheDocument());
    const kpi = (title: string) => within(screen.getByText(title).closest('[data-slot="card"]') as HTMLElement);
    expect(kpi('MRR estimado').getByText('USD 1,200')).toBeInTheDocument();
    expect(kpi('MRR estimado').getByText('Precios de plan normalizados a 30 días')).toBeInTheDocument();
    expect(kpi('ARR estimado').getByText('USD 14,400')).toBeInTheDocument();
    expect(kpi('ARR estimado').getByText('MRR estimado × 12; no son cobros')).toBeInTheDocument();
    expect(kpi('Tasa estimada de inactivación').getByText('0%')).toBeInTheDocument();
    expect(kpi('Tasa estimada de inactivación').getByText(/inactivas actualizadas en 30 días/i)).toBeInTheDocument();
    expect(kpi('LTV aproximado por licencia').getByText('USD 1,200')).toBeInTheDocument();
    expect(kpi('LTV aproximado por licencia').getByText(/valor real del cliente no disponible/i)).toBeInTheDocument();
    expect(kpi('Licencias marcadas activas').getByText('3')).toBeInTheDocument();
    expect(kpi('Precio medio mensual por licencia').getByText('USD 400')).toBeInTheDocument();
    expect(kpi('Precio medio mensual por licencia').getByText('Por registro de licencia marcada activa, no por empresa')).toBeInTheDocument();
    expect(screen.queryByText('Cancelaciones últimos 30 días')).not.toBeInTheDocument();
  });

  it('no convierte una división sin licencias en un promedio o tasa confirmada igual a cero', async () => {
    getAdminSubscriptionRevenueActionMock.mockResolvedValueOnce({
      success: true,
      data: { ...revenueFixture, activeLicenses: 0, inactiveLicenses: 0, mrr: 0, arr: 0,
        avgRevenuePerTenant: 0, churnRate: 0, ltv: 0, licenseHistory: [], comparison: null,
        projectedRevenue: { fromExpiring: 0, fromNew: 0, expiringCount: 0 } },
    });
    render(<SubscriptionsRevenuePage />);
    await waitFor(() => expect(screen.getByText('Revenue de Suscripciones')).toBeInTheDocument());
    const kpi = (title: string) => within(screen.getByText(title).closest('[data-slot="card"]') as HTMLElement);
    expect(kpi('MRR estimado').getByText('USD 0')).toBeInTheDocument();
    expect(kpi('ARR estimado').getByText('USD 0')).toBeInTheDocument();
    expect(kpi('Tasa estimada de inactivación').getByText('No disponible')).toBeInTheDocument();
    expect(kpi('LTV aproximado por licencia').getByText('No disponible')).toBeInTheDocument();
    expect(kpi('Precio medio mensual por licencia').getByText('No disponible')).toBeInTheDocument();
    expect(kpi('Licencias marcadas activas').getByText('0')).toBeInTheDocument();
  });

  it('renderiza las métricas cuando la action responde correctamente', async () => {
    getAdminSubscriptionRevenueActionMock.mockResolvedValue({
      success: true,
      data: revenueFixture,
    });

    render(<SubscriptionsRevenuePage />);

    await waitFor(() => {
      expect(screen.getByText('Revenue de Suscripciones')).toBeInTheDocument();
    });

    expect(screen.getByText('MRR estimado')).toBeInTheDocument();
    expect(screen.getAllByText('USD 1,200').length).toBeGreaterThan(0);
    expect(screen.getByText('Licencias marcadas activas')).toBeInTheDocument();
  });

  it.each([6, 3])('limpia fechas y consulta sólo el período por defecto cuando el anterior era %s', async period => {
    getAdminSubscriptionRevenueActionMock.mockResolvedValue({ success: true, data: revenueFixture });
    render(<SubscriptionsRevenuePage />);
    await screen.findByText('Revenue de Suscripciones');

    if (period !== 6) {
      fireEvent.change(screen.getByLabelText('Período rápido'), { target: { value: String(period) } });
      await screen.findByText('Revenue de Suscripciones');
    }
    fireEvent.change(screen.getByLabelText('Fecha inicio'), { target: { value: '2026-02-01' } });
    fireEvent.change(screen.getByLabelText('Fecha fin'), { target: { value: '2026-02-28' } });
    fireEvent.click(screen.getByRole('button', { name: 'Aplicar' }));
    await waitFor(() => expect(getAdminSubscriptionRevenueActionMock).toHaveBeenLastCalledWith({
      months: period, startDate: '2026-02-01', endDate: '2026-02-28',
    }));
    await screen.findByText('Revenue de Suscripciones');

    getAdminSubscriptionRevenueActionMock.mockClear();
    vi.useFakeTimers();
    try {
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Limpiar' }));
        await vi.advanceTimersByTimeAsync(100);
      });
      expect(getAdminSubscriptionRevenueActionMock.mock.calls).toEqual([[{ months: 6 }]]);
      expect(screen.getByLabelText('Fecha inicio')).toHaveValue('');
      expect(screen.getByLabelText('Fecha fin')).toHaveValue('');
    } finally {
      vi.useRealTimers();
    }
  });

  it('conserva el resultado más reciente cuando una lectura anterior termina tarde', async () => {
    let resolveOlder!: (value: unknown) => void;
    getAdminSubscriptionRevenueActionMock
      .mockImplementationOnce(() => new Promise(resolve => { resolveOlder = resolve; }))
      .mockResolvedValueOnce({ success: true, data: revenueFixture });
    render(<React.StrictMode><SubscriptionsRevenuePage /></React.StrictMode>);

    await waitFor(() => expect(getAdminSubscriptionRevenueActionMock).toHaveBeenCalledTimes(2));
    await screen.findByText('Revenue de Suscripciones');
    await act(async () => {
      resolveOlder({ success: true, data: { ...revenueFixture, mrr: 999 } });
    });
    const mrr = within(screen.getByText('MRR estimado').closest('[data-slot="card"]') as HTMLElement);
    expect(mrr.getByText('USD 1,200')).toBeInTheDocument();
    expect(mrr.queryByText('USD 999')).not.toBeInTheDocument();
  });
});
