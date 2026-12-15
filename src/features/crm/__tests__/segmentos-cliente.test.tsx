import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
const state = vi.hoisted(() => ({ consultar: vi.fn(), buscar: vi.fn() }));
vi.mock('../actions', () => ({
  getSegmentosDeClienteAction: state.consultar, buscarClientesSelectorAction: state.buscar,
}));
import { SegmentosCliente } from '../components/segmentos-cliente';

describe('consulta de segmentos', () => {
  beforeEach(() => vi.clearAllMocks());
  it('permite seleccionar el cliente por nombre para consultar sus segmentos', async () => {
    state.buscar.mockResolvedValue({ success: true, data: [{ clienteId: 'c1', nombre: 'Ana' }] });
    state.consultar.mockResolvedValue({ success: true, data: [] });
    render(<SegmentosCliente />);
    fireEvent.change(screen.getByLabelText('Buscar cliente por nombre'), { target: { value: 'Ana' } });
    fireEvent.click(screen.getByRole('button', { name: 'Buscar clientes' }));
    fireEvent.click(await screen.findByRole('button', { name: /Ana.*c1/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Consultar segmentos' }));
    expect(state.consultar).toHaveBeenCalledWith('c1');
  });
  it('consulta solo un cliente indicado y descarta los resultados al editar el ID', async () => {
    state.consultar.mockResolvedValue({ success: true, data: [{ id: 's1', segmento: { nombre: 'VIP' } }] });
    render(<SegmentosCliente />);
    const input = screen.getByLabelText('Identificador del cliente');
    const button = screen.getByRole('button', { name: 'Consultar segmentos' });
    expect(button).toBeDisabled();
    fireEvent.change(input, { target: { value: ' c1 ' } });
    fireEvent.click(button);
    expect(await screen.findByText('VIP')).toBeInTheDocument();
    expect(state.consultar).toHaveBeenCalledWith('c1');
    fireEvent.change(input, { target: { value: 'c2' } });
    expect(screen.queryByText('VIP')).not.toBeInTheDocument();
  });

  it('no confunde error de licencia con una lista vacía y permite reintentar', async () => {
    state.consultar.mockResolvedValueOnce({ success: false, error: { code: 'FEATURE_NOT_AVAILABLE', message: 'Sin licencia' } })
      .mockResolvedValueOnce({ success: true, data: [] });
    render(<SegmentosCliente />);
    fireEvent.change(screen.getByLabelText('Identificador del cliente'), { target: { value: 'c1' } });
    const button = screen.getByRole('button', { name: 'Consultar segmentos' });
    fireEvent.click(button);
    expect(await screen.findByRole('alert')).toHaveTextContent('Sin licencia');
    expect(screen.queryByText('No hay segmentos asignados.')).not.toBeInTheDocument();
    fireEvent.click(button);
    expect(await screen.findByText('No hay segmentos asignados.')).toBeInTheDocument();
  });
});
