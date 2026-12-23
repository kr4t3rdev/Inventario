import { describe, expect, it, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
const s = vi.hoisted(() => ({ triggers: vi.fn() }));
vi.mock('../actions', () => ({ getTriggersAction: s.triggers }));
import { TriggersFidelizacion } from '../components/triggers-fidelizacion';

describe('consulta de reglas de automatización', () => {
  it('distingue configuración activa de una acción ejecutada y no ofrece activación', async () => {
    s.triggers.mockResolvedValue({ success: true, data: [{
      triggerId: 't1', nombre: 'Compra', evento: 'COMPRA_COMPLETADA', accion: 'EMAIL', canal: 'EMAIL', activo: true, vecesMaximo: null,
    }] });
    render(<TriggersFidelizacion />);
    fireEvent.click(screen.getByRole('button', { name: /consultar reglas/i }));
    expect(await screen.findByText(/Compra · COMPRA_COMPLETADA/)).toBeInTheDocument();
    expect(screen.getByText(/Configuración activa/)).toBeInTheDocument();
    expect(screen.getByText(/No implica ejecución/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /activar|enviar|ejecutar|crear/i })).not.toBeInTheDocument();
  });
});
