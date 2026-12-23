import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, fireEvent, screen } from '@testing-library/react';
const state = vi.hoisted(() => ({ user: vi.fn(), cupones: vi.fn() }));
vi.mock('@/lib/server-actions', () => ({
  getCurrentUser: state.user,
  withAction: (action: unknown) => action,
}));
vi.mock('@/features/lealtad/actions', () => ({
  getProgramaLealtadAction: vi.fn(), getClienteLealtadAction: vi.fn(), getHistorialPuntosAction: vi.fn(),
}));
vi.mock('@/features/cupones/actions', () => ({ getCuponesAction: state.cupones }));
import LealtadPage from '../lealtad/page';

afterEach(() => vi.unstubAllEnvs());
const user = { userId: 'a', role: 'regularUser', tenantId: 't1', planFeatures: {},
  permissions: new Set(['operaciones.cupones.gestionar']) };
describe('página de lealtad y cupones', () => {
  it('no monta consultas sin licencia', async () => {
    state.user.mockResolvedValue(user);
    render(await LealtadPage());
    expect(screen.getByText(/no incluye lealtad/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /consultar/i })).not.toBeInTheDocument();
  });
  it('cupones sin lealtad: muestra cupos y cashback bloqueado sin mutaciones', async () => {
    vi.stubEnv('CRM_CASHBACK_PUNTOS_ENABLED', 'true');
    state.user.mockResolvedValue({ ...user, planFeatures: { 'cupones-promociones': true } });
    state.cupones.mockResolvedValue({ success: true, data: [{
      cuponId: 'c1', codigo: 'VIP', tipo: 'PORCENTAJE', vecesUsado: 4, vecesMaximo: 5, validoDesde: '2026-01-01', validoHasta: null,
    }, {
      cuponId: 'c2', codigo: 'CASH', tipo: 'CASHBACK_PUNTOS', vecesUsado: 0, vecesMaximo: null, validoDesde: '2026-01-01', validoHasta: null,
    }] });
    render(await LealtadPage());
    expect(screen.queryByRole('button', { name: /programa activo/i })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /consultar cupones/i }));
    expect(await screen.findByText(/VIP/)).toBeInTheDocument();
    expect(screen.getByText(/Usos: 4 de 5/)).toBeInTheDocument();
    expect(screen.getByText(/cashback no habilitado/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /crear|editar|canjear/i })).not.toBeInTheDocument();
  });
  it('con flag y ambas prestaciones informa validación requerida, sin activar administración', async () => {
    vi.stubEnv('CRM_CASHBACK_PUNTOS_ENABLED', 'true');
    state.user.mockResolvedValue({ ...user, planFeatures: { 'cupones-promociones': true, 'lealtad-programa': true } });
    state.cupones.mockResolvedValue({ success: true, data: [{ cuponId: 'c2', codigo: 'CASH', tipo: 'CASHBACK_PUNTOS',
      vecesUsado: 0, vecesMaximo: null, validoDesde: '2026-01-01', validoHasta: null }] });
    render(await LealtadPage());
    fireEvent.click(screen.getByRole('button', { name: /consultar cupones/i }));
    expect(await screen.findByText(/Cashback en puntos: requiere validación en POS/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /crear|editar|canjear/i })).not.toBeInTheDocument();
  });
  it('un vendedor con ambas licencias conserva lealtad sin ver el catálogo de cupones', async () => {
    state.user.mockResolvedValue({ ...user, permissions: new Set(['ventas.venta.registrar']),
      planFeatures: { 'cupones-promociones': true, 'lealtad-programa': true } });
    render(await LealtadPage());
    expect(screen.getByRole('button', { name: 'Consultar programa activo' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /consultar cupones/i })).not.toBeInTheDocument();
  });
  it('lealtad sin cupones: monta solo programa y consultas', async () => {
    state.user.mockResolvedValue({ ...user, planFeatures: { 'lealtad-programa': true } });
    render(await LealtadPage());
    expect(screen.getByRole('button', { name: 'Consultar programa activo' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /consultar cupones/i })).not.toBeInTheDocument();
  });
});
