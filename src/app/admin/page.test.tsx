import React from 'react';
import { Prisma } from '@/generated/prisma/browser';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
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
    expect(screen.getByText(/Finanzas: última lectura recibida/i)).toBeInTheDocument();
    expect(screen.getByText('3 registros de venta')).toBeInTheDocument();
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

  it('conserva los conteos financieros sin mostrar dinero ni comparaciones no valoradas', async () => {
    vi.mocked(getAdminFinanceAction).mockResolvedValueOnce({
      success: true,
      data: {
        ...finance,
        revenueTrend: [{ fecha: '2026-12-23', ingresos: 400 }],
        revenueComparison: { current7DaysRevenue: 400, previous7DaysRevenue: 200 },
      },
    });
    render(<AdminDashboardPage />);
    await waitFor(() => expect(screen.getByText('37')).toBeInTheDocument());
    expect(screen.getByText(/Finanzas: última lectura recibida/i)).toBeInTheDocument();
    expect(screen.getByText('3 registros de venta')).toBeInTheDocument();
    expect(screen.getByText('3 registros de gasto')).toBeInTheDocument();
    expect(screen.getAllByText('1 cuenta')).toHaveLength(2);
    expect(screen.getByText(/la fuente no identifica moneda ni unidad/i)).toBeInTheDocument();
    expect(screen.getByText(/tendencia monetaria no disponible/i)).toBeInTheDocument();
    expect(screen.queryByText(/\$[0-9]/)).not.toBeInTheDocument();
    expect(screen.queryByText('100%')).not.toBeInTheDocument();
  });

  it('alinea el alcance de conteos de portada con la misma fuente de Finanzas Globales', async () => {
    render(<AdminDashboardPage />);
    await waitFor(() => expect(screen.getByText('37')).toBeInTheDocument());
    expect(screen.getAllByText('Registros de venta')).toHaveLength(2);
    expect(screen.getByText('Registros de gasto')).toBeInTheDocument();
    expect(screen.getByText('3 registros de venta')).toBeInTheDocument();
    expect(screen.getByText('3 registros de gasto')).toBeInTheDocument();
    expect(screen.getAllByText('1 cuenta')).toHaveLength(2);
    expect(screen.getByText(/conteos de filas en empresas con alguna licencia no demo/i)).toBeInTheDocument();
    expect(screen.getByText(/sin período delimitado ni recuento de documentos únicos/i)).toBeInTheDocument();
    expect(screen.getByText(/no acredita transacciones confirmadas ni cobros/i)).toBeInTheDocument();
    expect(screen.getByText(/saldos consolidados no están disponibles/i)).toBeInTheDocument();
    expect(screen.queryByText('Documentos de venta')).not.toBeInTheDocument();
  });

  it('identifica la serie limitada de altas sin atribuir la variación al total de usuarios', async () => {
    vi.mocked(getAdminSystemHealthAction).mockResolvedValueOnce({
      success: true, data: {
        ...health,
        usersTrend: [
          { fecha: '2026-12-17', usuarios: 0 },
          { fecha: '2026-12-18', usuarios: 0 },
          { fecha: '2026-12-19', usuarios: 0 },
          { fecha: '2026-12-20', usuarios: 0 },
          { fecha: '2026-12-21', usuarios: 0 },
          { fecha: '2026-12-22', usuarios: 2 },
          { fecha: '2026-12-23', usuarios: 2 },
        ],
        usersComparison: { current7DaysUsers: 4, previous7DaysUsers: 2 },
      },
    });
    render(<AdminDashboardPage />);
    await waitFor(() => expect(screen.getByText('37')).toBeInTheDocument());
    expect(screen.getByText('Altas incluidas en la serie consultada (7 grupos diarios)')).toBeInTheDocument();
    expect(screen.getByText(/la consulta limita la base a 10.000 registros/i)).toBeInTheDocument();
    expect(screen.getByText(/la serie y su comparación pueden estar incompletas; no miden usuarios activos/i)).toBeInTheDocument();
    expect(screen.getByText('Total de altas incluidas: 4')).toBeInTheDocument();
    expect(screen.getByText('Promedio de la serie: 0.6/día')).toBeInTheDocument();
    expect(screen.getByText('Variación de altas consultadas: +100%')).toBeInTheDocument();
    expect(screen.getByText(/comparación de 7 grupos diarios vs 7 anteriores/i)).toBeInTheDocument();
  });

  it('rotula los mismos conteos de Salud como registros y subconjunto no aditivo', async () => {
    vi.mocked(getAdminSystemHealthAction).mockResolvedValueOnce({
      success: true, data: { ...health, licenses: { ...health.licenses, expiringSoon: 2 } },
    });
    render(<AdminDashboardPage />);
    await waitFor(() => expect(screen.getByText('37')).toBeInTheDocument());
    expect(screen.getByText('Registros de sesión activos')).toBeInTheDocument();
    expect(screen.getByText('19')).toBeInTheDocument();
    expect(screen.getByText(/no representan personas únicas/i)).toBeInTheDocument();
    expect(screen.getByText('Licencias marcadas activas')).toBeInTheDocument();
    expect(screen.getByText('8')).toBeInTheDocument();
    expect(screen.getByText('Marcadas activas por vencer')).toBeInTheDocument();
    expect(screen.getByText('2')).toBeInTheDocument();
    expect(screen.getByText(/subconjunto de marcadas activas; no se suma/i)).toBeInTheDocument();
    expect(screen.getByText(/no acredita vigencia ni cobro/i)).toBeInTheDocument();
    expect(screen.getByText('2 licencias marcadas activas están por vencer en los próximos 30 días')).toBeInTheDocument();
  });

  it('describe las empresas consultadas, membresías y vigencia sin inventar datos', async () => {
    vi.mocked(getAdminTenantsAction).mockResolvedValueOnce({
      success: true, data: [
        { tenantId: 'a', nombre: 'Empresa A', totalUsers: 0, licenseActive: true, plan: 'Profesional' },
        { tenantId: 'b', nombre: 'Empresa B', totalUsers: 2, licenseActive: false, plan: null },
        { tenantId: 'c', nombre: 'Empresa C', licenseActive: true, plan: null },
        { tenantId: 'd', nombre: 'Empresa D', totalUsers: 1 },
      ],
    });
    render(<AdminDashboardPage />);
    await screen.findByText('Empresa A');
    expect(screen.getByText('Empresas con alguna licencia no demo')).toBeInTheDocument();
    expect(screen.getByText(/membresías registradas, no usuarios únicos/i)).toBeInTheDocument();
    const row = (name: string) => within(screen.getByText(name).parentElement!);
    expect(row('Empresa A').getByText('0 membresías registradas')).toBeInTheDocument();
    expect(row('Empresa A').getByText('Profesional · licencia no demo vigente')).toBeInTheDocument();
    expect(row('Empresa B').getByText('2 membresías registradas')).toBeInTheDocument();
    expect(row('Empresa B').getByText('Sin licencia no demo vigente')).toBeInTheDocument();
    expect(row('Empresa C').getByText('Membresías no informadas')).toBeInTheDocument();
    expect(row('Empresa C').getByText('Licencia no demo vigente · plan no informado')).toBeInTheDocument();
    expect(row('Empresa D').getByText('1 membresía registrada')).toBeInTheDocument();
    expect(row('Empresa D').getByText('Vigencia no informada')).toBeInTheDocument();
  });

  it('distingue lista vacía confirmada de lectura fallida sin limitarla a planes activos', async () => {
    vi.mocked(getAdminTenantsAction)
      .mockResolvedValueOnce({ success: true, data: [] })
      .mockResolvedValueOnce(failure);
    render(<AdminDashboardPage />);
    await waitFor(() => {
      expect(screen.getByText('No hay empresas con licencia no demo en la consulta')).toBeInTheDocument();
      expect(screen.getByText(/Empresas: última lectura recibida/i)).toBeInTheDocument();
      expect(screen.queryByText('No hay empresas reales con plan activo para mostrar')).not.toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole('button', { name: 'Actualizar' }));
    await waitFor(() => {
      expect(screen.getByText(/Empresas: lectura anterior/i)).toBeInTheDocument();
      expect(screen.getByText('No hay empresas con licencia no demo en la consulta')).toBeInTheDocument();
    });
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

  it.each([false, true])('conserva las tres fuentes de la consulta más reciente si la anterior termina tarde (fallo=%s)', async olderFailed => {
    let resolveTenants!: (value: Awaited<ReturnType<typeof getAdminTenantsAction>>) => void;
    let resolveFinance!: (value: Awaited<ReturnType<typeof getAdminFinanceAction>>) => void;
    let resolveHealth!: (value: Awaited<ReturnType<typeof getAdminSystemHealthAction>>) => void;
    vi.mocked(getAdminTenantsAction).mockImplementationOnce(() => new Promise(resolve => { resolveTenants = resolve; }));
    vi.mocked(getAdminFinanceAction).mockImplementationOnce(() => new Promise(resolve => { resolveFinance = resolve; }));
    vi.mocked(getAdminSystemHealthAction).mockImplementationOnce(() => new Promise(resolve => { resolveHealth = resolve; }));
    render(<React.StrictMode><AdminDashboardPage /></React.StrictMode>);
    await waitFor(() => {
      expect(getAdminTenantsAction).toHaveBeenCalledTimes(2);
      expect(getAdminFinanceAction).toHaveBeenCalledTimes(2);
      expect(getAdminSystemHealthAction).toHaveBeenCalledTimes(2);
    });
    await screen.findByText('Empresa sintética');
    const sources = ['Empresas', 'Finanzas', 'Salud'];
    const receipts = sources.map(source =>
      screen.getByText(new RegExp(`${source}: última lectura recibida`, 'i')).textContent);

    vi.useFakeTimers();
    vi.setSystemTime(new Date('2030-01-01T12:00:00Z'));
    try {
      await act(async () => {
        resolveTenants(olderFailed ? failure : { success: true, data: [{ ...tenants[0], nombre: 'Empresa antigua' }] });
        resolveFinance(olderFailed ? failure : { success: true, data: {
          ...finance, revenue: { ...finance.revenue, totalVentas: 98 },
        } });
        resolveHealth(olderFailed ? failure : { success: true, data: {
          ...health, users: { total: 999, byRole: [] },
        } });
      });
      expect(screen.getByText('Empresa sintética')).toBeInTheDocument();
      expect(screen.queryByText('Empresa antigua')).not.toBeInTheDocument();
      expect(screen.getByText('3 registros de venta')).toBeInTheDocument();
      expect(screen.getByText('37')).toBeInTheDocument();
      expect(screen.queryByText('999')).not.toBeInTheDocument();
      sources.forEach((source, i) => {
        expect(screen.getByText(new RegExp(`${source}: última lectura recibida`, 'i')))
          .toHaveTextContent(receipts[i]!);
        expect(screen.queryByText(new RegExp(`${source}: lectura anterior`, 'i'))).not.toBeInTheDocument();
      });
      expect(screen.getByRole('button', { name: 'Actualizar' })).toBeEnabled();
    } finally {
      vi.useRealTimers();
    }
  });
});
