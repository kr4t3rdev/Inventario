import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
const state = vi.hoisted(() => ({ actualizar: vi.fn(), buscar: vi.fn() }));
vi.mock('../actions', () => ({
  actualizarPerfilCdpAction: state.actualizar, buscarClientesSelectorAction: state.buscar,
}));
import { EditarPerfilCdp } from '../components/editar-perfil-cdp';

describe('edición CDP sin borrado implícito', () => {
  beforeEach(() => vi.clearAllMocks());
  it('permite seleccionar por nombre el cliente a actualizar', async () => {
    state.buscar.mockResolvedValue({ success: true, data: [{ clienteId: 'c2', nombre: 'Ana' }] });
    state.actualizar.mockResolvedValue({ success: true, data: { actualizado: true } });
    render(<EditarPerfilCdp permitido />);
    fireEvent.change(screen.getByLabelText('Buscar cliente por nombre'), { target: { value: 'Ana' } });
    fireEvent.click(screen.getByRole('button', { name: 'Buscar clientes' }));
    fireEvent.click(await screen.findByRole('button', { name: /Ana.*c2/ }));
    fireEvent.change(screen.getByLabelText('Nuevo valor'), { target: { value: 'ana@example.invalid' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar dato' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Dato actualizado');
    expect(state.actualizar).toHaveBeenCalledWith({ clienteId: 'c2', email: 'ana@example.invalid' });
  });
  it('el lector no ve controles de escritura', () => {
    render(<EditarPerfilCdp permitido={false} />);
    expect(screen.getByText('Solo consulta.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Guardar dato' })).not.toBeInTheDocument();
    expect(state.actualizar).not.toHaveBeenCalled();
  });
  it('envía únicamente el campo editado, nunca null en datos no consultados', async () => {
    state.actualizar.mockResolvedValue({ success: true, data: { actualizado: true } });
    render(<EditarPerfilCdp permitido />);
    fireEvent.change(screen.getByLabelText('Cliente a actualizar'), { target: { value: ' c1 ' } });
    fireEvent.change(screen.getByLabelText('Dato a actualizar'), { target: { value: 'telefonoSecondary' } });
    fireEvent.change(screen.getByLabelText('Nuevo valor'), { target: { value: '555000' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar dato' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Dato actualizado');
    expect(state.actualizar).toHaveBeenCalledExactlyOnceWith({ clienteId: 'c1', telefonoSecondary: '555000' });
  });

  it('al seleccionar otro cliente descarta el dato preparado para el anterior', async () => {
    state.buscar.mockResolvedValueOnce({ success: true, data: [{ clienteId: 'c1', nombre: 'Ana' }] });
    state.buscar.mockResolvedValueOnce({ success: true, data: [{ clienteId: 'c2', nombre: 'Luis' }] });
    render(<EditarPerfilCdp permitido />);
    const buscar = screen.getByLabelText('Buscar cliente por nombre');
    fireEvent.change(buscar, { target: { value: 'Ana' } });
    fireEvent.click(screen.getByRole('button', { name: 'Buscar clientes' }));
    fireEvent.click(await screen.findByRole('button', { name: /Ana.*c1/ }));
    fireEvent.change(screen.getByLabelText('Nuevo valor'), { target: { value: 'ana@example.invalid' } });
    fireEvent.change(buscar, { target: { value: 'Luis' } });
    fireEvent.click(screen.getByRole('button', { name: 'Buscar clientes' }));
    fireEvent.click(await screen.findByRole('button', { name: /Luis.*c2/ }));
    expect(screen.getByLabelText('Cliente a actualizar')).toHaveValue('c2');
    expect(screen.getByLabelText('Nuevo valor')).toHaveValue('');
    expect(screen.getByRole('button', { name: 'Guardar dato' })).toBeDisabled();
    expect(state.actualizar).not.toHaveBeenCalled();
    state.actualizar.mockResolvedValue({ success: true, data: { actualizado: true } });
    fireEvent.change(screen.getByLabelText('Nuevo valor'), { target: { value: 'luis@example.invalid' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar dato' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Dato actualizado');
    expect(state.actualizar).toHaveBeenCalledExactlyOnceWith({ clienteId: 'c2', email: 'luis@example.invalid' });
  });

  it('al cambiar el ID manualmente descarta el valor pendiente', () => {
    render(<EditarPerfilCdp permitido />);
    const cliente = screen.getByLabelText('Cliente a actualizar');
    fireEvent.change(cliente, { target: { value: 'c1' } });
    fireEvent.change(screen.getByLabelText('Nuevo valor'), { target: { value: 'ana@example.invalid' } });
    fireEvent.change(cliente, { target: { value: 'c2' } });
    expect(screen.getByLabelText('Nuevo valor')).toHaveValue('');
    expect(screen.getByRole('button', { name: 'Guardar dato' })).toBeDisabled();
    expect(state.actualizar).not.toHaveBeenCalled();
  });
});
