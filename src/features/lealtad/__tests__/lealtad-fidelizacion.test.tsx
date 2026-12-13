import { describe, expect, it, vi } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
const state = vi.hoisted(() => ({ programa: vi.fn(), perfil: vi.fn(), historial: vi.fn() }));
vi.mock('../actions', () => ({
  getProgramaLealtadAction: state.programa, getClienteLealtadAction: state.perfil, getHistorialPuntosAction: state.historial,
}));
import { LealtadFidelizacion } from '../components/lealtad-fidelizacion';

describe('consultas de fidelización', () => {
  it('muestra programa activo y sus tiers sin habilitar administración', async () => {
    state.programa.mockResolvedValue({ success: true, data: {
      programaId: 'p1', nombre: 'Fidelidad', puntosPorPeso: 2, puntosMinimos: 100, valorCanje: 10,
      tiers: [{ tierId: 'n1', nombre: 'Oro', orden: 1, umbralGasto: 500, umbralFrecuencia: null }],
    } });
    render(<LealtadFidelizacion />);
    fireEvent.click(screen.getByRole('button', { name: 'Consultar programa activo' }));
    expect(await screen.findByText('Fidelidad')).toBeInTheDocument();
    expect(screen.getByText(/Oro/)).toBeInTheDocument();
    expect(screen.getByText(/Solo consulta/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /crear|editar|canjear/i })).not.toBeInTheDocument();
  });
  it('saldo y nivel son reales y el fallo de historial no los oculta ni inventa ceros', async () => {
    state.perfil.mockResolvedValue({ success: true, data: {
      clienteId: 'c1', saldoPuntos: 42, puntosGanados: 50, puntosCanjeados: 8, tierActual: 'Plata',
      programa: { nombre: 'Fidelidad', activo: true },
    } });
    state.historial.mockResolvedValue({ success: false, error: { message: 'Historial no disponible' } });
    render(<LealtadFidelizacion />);
    const seccion = (nombre: string) => screen.getByRole('heading', { name: nombre }).closest('section')!;
    for (const nombre of ['Saldo del cliente', 'Historial de puntos']) {
      const area = within(seccion(nombre));
      fireEvent.change(area.getByLabelText('Identificador del cliente'), { target: { value: 'c1' } });
      fireEvent.click(area.getByRole('button', { name: /consultar/i }));
    }
    expect(await screen.findByText(/Saldo: 42/)).toBeInTheDocument();
    expect(screen.getByText(/Nivel registrado: Plata/)).toBeInTheDocument();
    expect(await screen.findByRole('alert')).toHaveTextContent('Historial no disponible');
    expect(screen.queryByText('Sin movimientos.')).not.toBeInTheDocument();
  });
});
