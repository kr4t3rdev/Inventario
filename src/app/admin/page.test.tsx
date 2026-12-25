import React from 'react';
import { Prisma } from '@/generated/prisma/browser';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/features/admin', () => ({
  getAdminTenantsAction: vi.fn(),
  getAdminFinanceAction: vi.fn(),
  getAdminSystemHealthAction: vi.fn(),
}));

import {
  getAdminFinanceAction, getAdminSystemHealthAction, getAdminTenantsAction,
} from '@/features/admin';
import AdminDashboardPage from './page';

const health = {
  users: { total: 37, byRole: [] },
  tenants: { total: 3 },
  sessions: { active: 19 },
  licenses: { total: 9, active: 8, expiringSoon: 0 },
  usersTrend: [],
  usersComparison: { current7DaysUsers: 0, previous7DaysUsers: 0 },
};
const tenants = [{ tenantId: 'fixture-1', nombre: 'Empresa sintética', totalUsers: 1 }];
const finance = {
  tenantCount: 3,
  revenue: {
    totalIngresos: 2000, totalVentas: 2, totalVentasMonto: 1500,
    totalVentasServicios: 1, totalServiciosMonto: 500,
  },
  gastos: { totalMonto: 700, totalGastos: 3 },
  cuentasPorCobrar: { total: 1, saldoPendiente: 800 },
  cuentasPorPagar: { total: 1, saldoPendiente: new Prisma.Decimal(900) },
  revenueTrend: [],
  revenueComparison: { current7DaysRevenue: 0, previous7DaysRevenue: 0 },
};
const failure = {
  success: false as const, error: { message: 'Consulta fallida', code: 'INTERNAL_ERROR' },
};

describe('/admin dashboard: lecturas independientes', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(getAdminTenantsAction).mockResolvedValue({ success: true, data: tenants });
    vi.mocked(getAdminFinanceAction).mockResolvedValue({ success: true, data: finance });
    vi.mocked(getAdminSystemHealthAction).mockResolvedValue({ success: true, data: health });
  });

  it('conserva resultados válidos cuando salud falla sin afirmar normalidad', async () => {
    vi.mocked(getAdminSystemHealthAction).mockResolvedValueOnce(failure);
    render(<AdminDashboardPage />);
    await waitFor(() => expect(screen.getByText('Empresa sintética')).toBeInTheDocument());
    expect(screen.getByText(/Salud: no disponible/i)).toBeInTheDocument();
    expect(screen.getAllByText('$' + finance.revenue.totalIngresos.toLocaleString()).length).toBeGreaterThan(0);
    expect(screen.queryByText('El sistema funciona con normalidad')).not.toBeInTheDocument();
    expect(screen.queryByText(/^Actualizado:/)).not.toBeInTheDocument();
    expect(screen.getAllByText('Sin datos').length).toBeGreaterThanOrEqual(4);
  });

  it('finaliza la consulta cuando una fuente rechaza sin perder otras lecturas', async () => {
    vi.mocked(getAdminFinanceAction).mockRejectedValueOnce(new Error('transitorio'));
    render(<AdminDashboardPage />);
    await waitFor(() => expect(screen.getByText('Empresa sintética')).toBeInTheDocument());
    expect(screen.getByText(/Finanzas: no disponible/i)).toBeInTheDocument();
    expect(screen.getByText('37')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Actualizar' })).toBeEnabled();
  });

  it('no cambia la hora de la fuente fallida en una actualización parcial', async () => {
    vi.mocked(getAdminSystemHealthAction).mockResolvedValueOnce({ success: true, data: health })
      .mockResolvedValueOnce(failure);
    render(<AdminDashboardPage />);
    await waitFor(() => expect(screen.getByText('37')).toBeInTheDocument());
    const before = screen.getByText(/Salud: última lectura recibida/i).textContent;
    fireEvent.click(screen.getByRole('button', { name: 'Actualizar' }));
    await waitFor(() => expect(screen.getByText(/Salud: lectura anterior/i)).toBeInTheDocument());
    expect(screen.getByText(/Salud: última lectura recibida/i)).toHaveTextContent(before!);
    expect(screen.getByText('37')).toBeInTheDocument();
    expect(screen.queryByText('El sistema funciona con normalidad')).not.toBeInTheDocument();
  });
});
