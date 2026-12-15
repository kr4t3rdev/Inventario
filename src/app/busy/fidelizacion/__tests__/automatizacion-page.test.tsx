import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
const s = vi.hoisted(() => ({ user: vi.fn() }));
vi.mock('@/lib/server-actions', () => ({
  getCurrentUser: s.user,
  withAction: (action: unknown) => action,
}));
vi.mock('@/features/automatizacion/actions', () => ({ getTriggersAction: vi.fn(), getWebhooksAction: vi.fn() }));
vi.mock('@/features/automatizacion/actions-observabilidad', () => ({
  getEstadoAutomatizacionAction: vi.fn(), getEjecucionesTriggerAction: vi.fn(),
}));
import AutomatizacionPage from '../automatizacion/page';

const base = { userId: 'u1', tenantId: 't1', role: 'regularUser',
  permissions: new Set(['operaciones.clientes.gestionar']), planFeatures: {} };
describe('página automatización', () => {
  it.each([base, { ...base, permissions: new Set(), planFeatures: { 'automatizacion-triggers': true } },
    { ...base, tenantId: null, planFeatures: { 'automatizacion-webhooks': true } }])('sin permiso, licencia o tenant no monta consultas', async actor => {
    s.user.mockResolvedValue(actor);
    render(await AutomatizacionPage());
    expect(screen.getByText(/no disponible para tu acceso/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /consultar/i })).not.toBeInTheDocument();
  });
  it('webhooks-only consulta metadatos y eventos internos, no triggers', async () => {
    s.user.mockResolvedValue({ ...base, planFeatures: { 'automatizacion-webhooks': true } });
    render(await AutomatizacionPage());
    expect(screen.getByRole('button', { name: /consultar webhooks/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /consultar estado de eventos/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /consultar reglas|consultar ejecuciones/i })).not.toBeInTheDocument();
  });
  it('triggers-only consulta reglas y ejecuciones, no destinos externos', async () => {
    s.user.mockResolvedValue({ ...base, planFeatures: { 'automatizacion-triggers': true } });
    render(await AutomatizacionPage());
    expect(screen.getByRole('button', { name: /consultar reglas/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /consultar ejecuciones/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /consultar webhooks|crear|simular|enviar/i })).not.toBeInTheDocument();
  });
});
