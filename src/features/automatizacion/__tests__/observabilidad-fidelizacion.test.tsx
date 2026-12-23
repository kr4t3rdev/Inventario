import { describe, expect, it, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
const s = vi.hoisted(() => ({ webhooks: vi.fn(), estado: vi.fn(), ejecuciones: vi.fn() }));
vi.mock('../actions', () => ({ getWebhooksAction: s.webhooks }));
vi.mock('../actions-observabilidad', () => ({
  getEstadoAutomatizacionAction: s.estado, getEjecucionesTriggerAction: s.ejecuciones,
}));
import { ObservabilidadFidelizacion } from '../components/observabilidad-fidelizacion';

describe('observabilidad sin entrega real', () => {
  it('cuenta retenidos y simulados sin presentarlos como enviados; webhook activo no implica entrega', async () => {
    s.estado.mockResolvedValue({ success: true, data: { retenidos: 3, simulados: 2, entregaHabilitada: false, entregas: { pendientes: 2, enProceso: 0, reintentos: 1, enviados: 3, fallosTerminales: 1, enviadosParaRevision: 2, fallosParaRevision: 1 } } });
    s.webhooks.mockResolvedValue({ success: true, data: [{ webhookId: 'w', url: 'https://example.invalid', eventos: ['COMPRA_COMPLETADA'], activo: true, entregaHabilitada: false }] });
    s.ejecuciones.mockResolvedValue({ success: true, data: [
      { ejecucionId: 'e1', triggerId: 't1', clienteId: 'c1', estado: 'SIMULADO', error: null, enviadoEn: null },
      { ejecucionId: 'e2', triggerId: 't1', clienteId: 'c1', estado: 'ENVIADO', error: null, enviadoEn: '2020-01-01T00:00:00.000Z' },
    ] });
    render(<ObservabilidadFidelizacion conTriggers conWebhooks />);
    for (const name of [/consultar estado de eventos/i, /consultar webhooks/i, /consultar ejecuciones/i]) {
      fireEvent.click(screen.getByRole('button', { name }));
    }
    expect(await screen.findByText('Retenidos: 3')).toBeInTheDocument();
    expect(screen.getByText('Simulados: 2')).toBeInTheDocument();
    expect(screen.getByText('Entrega externa deshabilitada.')).toBeInTheDocument();
    expect(screen.getByText('Entregas confirmadas: 3')).toBeInTheDocument();
    expect(screen.getByText('Fallos terminales: 1')).toBeInTheDocument();
    expect(screen.getByText(/Revisión de retención: 2 entregadas, 1 fallidas/)).toBeInTheDocument();
    expect(await screen.findByText('https://example.invalid')).toBeInTheDocument();
    expect(screen.getByText(/Configuración activa · Entrega deshabilitada/)).toBeInTheDocument();
    expect(await screen.findByText(/Simulado \(sin entrega\)/i)).toBeInTheDocument();
    expect(screen.getByText(/Enviado histórico/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /simular|enviar|activar|reintentar entrega/i })).not.toBeInTheDocument();
  });
  it('webhook-only no accede a ejecuciones de triggers', () => {
    render(<ObservabilidadFidelizacion conTriggers={false} conWebhooks />);
    expect(screen.getByRole('button', { name: /consultar webhooks/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /consultar ejecuciones/i })).not.toBeInTheDocument();
  });
});
