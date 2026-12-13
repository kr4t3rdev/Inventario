import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
const state = vi.hoisted(() => ({ user: vi.fn(), duplicados: vi.fn() }));
vi.mock('@/lib/server-actions', () => ({ getCurrentUser: state.user }));
vi.mock('@/features/crm/actions', () => ({
  getSegmentosDeClienteAction: vi.fn(), buscarDuplicadosAction: state.duplicados, actualizarPerfilCdpAction: vi.fn(),
}));
import PerfilCdpPage from '../crm/page';

const user = { userId: 'a', tenantId: 't1', role: 'regularUser', permissions: new Set(), planFeatures: {} };
describe('página CRM: features y permiso independientes', () => {
  beforeEach(() => vi.clearAllMocks());
  it('sin tenant o licencia evita montar consultas', async () => {
    state.user.mockResolvedValue(user);
    render(await PerfilCdpPage());
    expect(screen.getByText(/no incluye CRM/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /consultar/i })).not.toBeInTheDocument();
  });
  it('solo segmentación no ofrece duplicados ni edición', async () => {
    state.user.mockResolvedValue({ ...user, planFeatures: { 'crm-segmentacion': true } });
    render(await PerfilCdpPage());
    expect(screen.getByRole('button', { name: 'Consultar segmentos' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /duplicados/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Guardar dato' })).not.toBeInTheDocument();
  });
  it('CDP lector consulta duplicados con nombres y criterios sin control de fusión ni escritura', async () => {
    state.user.mockResolvedValue({ ...user, planFeatures: { 'crm-cdp': true } });
    state.duplicados.mockResolvedValue({ success: true, data: [{
      clienteA: { clienteId: 'a1', nombre: 'Ada' }, clienteB: { clienteId: 'a2', nombre: 'Ada B' },
      criteriosMatch: { email: true, telefono: false }, similitud: 80,
    }] });
    render(await PerfilCdpPage());
    fireEvent.click(screen.getByRole('button', { name: /consultar duplicados potenciales/i }));
    expect(await screen.findByText('Ada (a1) / Ada B (a2)')).toBeInTheDocument();
    expect(screen.getByText(/Similitud: 80%/)).toHaveTextContent('Criterios: email');
    expect(screen.queryByRole('button', { name: 'Guardar dato' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /fusionar/i })).not.toBeInTheDocument();
  });
  it('CDP gestor ve edición explícita', async () => {
    state.user.mockResolvedValue({ ...user, planFeatures: { 'crm-cdp': true }, permissions: new Set(['operaciones.clientes.gestionar']) });
    render(await PerfilCdpPage());
    expect(screen.getByRole('button', { name: 'Guardar dato' })).toBeInTheDocument();
  });
});
