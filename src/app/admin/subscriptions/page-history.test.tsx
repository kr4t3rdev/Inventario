import React from 'react';
import { render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { AdminSubscriptionRevenue } from '@/features/admin';

vi.mock('@/features/admin', () => ({ getAdminSubscriptionRevenueAction: vi.fn() }));
import { getAdminSubscriptionRevenueAction } from '@/features/admin';
import SubscriptionsRevenuePage from './page';

const fixture: AdminSubscriptionRevenue = {
  mrr: 90, arr: 1080, revenueByPlan: [], activeLicenses: 4, inactiveLicenses: 1,
  avgRevenuePerTenant: 22.5, churnRate: 0, ltv: 45,
  licenseHistory: [
    { mes: '2026-05', nuevasLicencias: 2, renovaciones: 3, ingresos: 150, mrr: 90, licenciasActivas: 4 },
    { mes: '2026-06', nuevasLicencias: 0, renovaciones: 0, ingresos: 0, mrr: 0, licenciasActivas: 0 },
  ],
  comparison: null,
  dateRange: { start: '2026-05-15T00:00:00.000Z', end: '2026-06-14T23:59:59.000Z', months: 2 },
  projectedRevenue: { fromExpiring: 0, fromNew: 0, expiringCount: 0 },
};

describe('/admin/subscriptions: fuentes del histórico', () => {
  it('distingue reconstrucción con datos actuales de renovaciones y cobros comprobados', async () => {
    vi.mocked(getAdminSubscriptionRevenueAction).mockResolvedValueOnce({ success: true, data: fixture });
    render(<SubscriptionsRevenuePage />);
    await waitFor(() => expect(screen.getByText('Revenue de Suscripciones')).toBeInTheDocument());
    const history = within(screen.getByText('Histórico estimado de licencias').closest('[data-slot="card"]') as HTMLElement);
    expect(history.getByText(/reconstrucción con fechas de registro y precio\/estado actuales/i)).toBeInTheDocument();
    expect(history.getByText(/no acredita renovaciones ni cobros/i)).toBeInTheDocument();
    expect(history.getByText('2 registros creados')).toBeInTheDocument();
    expect(history.getByText('3 registros anteriores actualizados')).toBeInTheDocument();
    expect(history.getByText('4 marcadas activas al cierre (estado actual)')).toBeInTheDocument();
    expect(history.getByText('USD 150')).toBeInTheDocument();
    expect(history.getAllByText('Suma teórica de precios actuales').length).toBe(2);
    expect(history.getByText('USD 90')).toBeInTheDocument();
    expect(history.getAllByText('MRR estimado con datos actuales').length).toBe(2);
    expect(history.queryByText(/3 renovaciones|ingresos del mes/i)).not.toBeInTheDocument();
  });

  it('identifica el rango de consulta y preserva los ceros reportados sin afirmar conciliación', async () => {
    vi.mocked(getAdminSubscriptionRevenueAction).mockResolvedValueOnce({ success: true, data: fixture });
    render(<SubscriptionsRevenuePage />);
    await waitFor(() => expect(screen.getByText('Revenue de Suscripciones')).toBeInTheDocument());
    expect(screen.getByText(/rango devuelto por la consulta:/i)).toBeInTheDocument();
    expect(screen.getByText(/2 meses calculados/i)).toBeInTheDocument();
    expect(screen.getByText(/la selección y reconstrucción mensual no acreditan un período conciliado/i)).toBeInTheDocument();
    const history = within(screen.getByText('Histórico estimado de licencias').closest('[data-slot="card"]') as HTMLElement);
    expect(history.getByText('0 registros creados')).toBeInTheDocument();
    expect(history.getByText('0 registros anteriores actualizados')).toBeInTheDocument();
    expect(history.getAllByText('USD 0')).toHaveLength(2);
  });
});
