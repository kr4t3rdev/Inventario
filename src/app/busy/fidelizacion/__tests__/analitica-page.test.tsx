import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
const s = vi.hoisted(() => ({ user: vi.fn() }));
vi.mock('@/lib/server-actions', () => ({
  getCurrentUser: s.user,
  withAction: (action: unknown) => action,
}));
vi.mock('@/features/cliente-analytics/actions', () => ({
  getCohortesAction: vi.fn(), getSegmentoDistribucionAction: vi.fn(), getClientesChurnRiskAction: vi.fn(), getTopClientesCLVAction: vi.fn(),
}));
import AnaliticaPage from '../analitica/page';

const user = { userId: 'u1', role: 'regularUser', tenantId: 't1', planFeatures: {} };
describe('página de analítica', () => {
  it.each([user, { ...user, tenantId: null, planFeatures: { 'cliente-analytics': true } }])('sin licencia o tenant no monta consultas', async actor => {
    s.user.mockResolvedValue(actor);
    render(await AnaliticaPage());
    expect(screen.getByText(/no incluye analítica/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /consultar/i })).not.toBeInTheDocument();
  });
  it('churn necesita entitlement independiente', async () => {
    s.user.mockResolvedValue({ ...user, planFeatures: { 'cliente-analytics': true } });
    render(await AnaliticaPage());
    expect(screen.getByRole('button', { name: /consultar distribución rfm/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /riesgo/i })).not.toBeInTheDocument();
  });
  it('ambas features habilitan lecturas, no job manual ni cron', async () => {
    s.user.mockResolvedValue({ ...user, planFeatures: { 'cliente-analytics': true, 'cliente-churn': true } });
    render(await AnaliticaPage());
    expect(screen.getByRole('button', { name: /consultar riesgo/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /ejecutar|programar/i })).not.toBeInTheDocument();
  });
});
