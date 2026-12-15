import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { SelectorCliente } from '../components/selector-cliente';

const { buscar } = vi.hoisted(() => ({ buscar: vi.fn() }));
vi.mock('../actions', () => ({ buscarClientesSelectorAction: buscar }));

describe('selector de clientes CRM', () => {
  it('busca por nombre y comunica el ID elegido', async () => {
    buscar.mockResolvedValueOnce({ success: true, data: [{ clienteId: 'c1', nombre: 'Ana' }] });
    const seleccionar = vi.fn();
    render(<SelectorCliente onSelect={seleccionar} />);
    fireEvent.change(screen.getByLabelText('Buscar cliente por nombre'), { target: { value: 'Ana' } });
    fireEvent.click(screen.getByRole('button', { name: 'Buscar clientes' }));
    fireEvent.click(await screen.findByRole('button', { name: /Ana.*c1/ }));
    expect(seleccionar).toHaveBeenCalledWith('c1');
  });

  it('descarta una respuesta anterior cuando se cambia el texto', async () => {
    let resolver!: (value: unknown) => void;
    buscar.mockImplementationOnce(() => new Promise((resolve) => { resolver = resolve; }));
    render(<SelectorCliente onSelect={vi.fn()} />);
    const campo = screen.getByLabelText('Buscar cliente por nombre');
    fireEvent.change(campo, { target: { value: 'Ana' } });
    fireEvent.click(screen.getByRole('button', { name: 'Buscar clientes' }));
    fireEvent.change(campo, { target: { value: 'Luis' } });
    resolver({ success: true, data: [{ clienteId: 'c1', nombre: 'Ana' }] });
    await waitFor(() => expect(screen.queryByRole('button', { name: /Ana.*c1/ })).not.toBeInTheDocument());
  });

  it('muestra el error de búsqueda', async () => {
    buscar.mockResolvedValueOnce({ success: false, error: { message: 'Sin acceso' } });
    render(<SelectorCliente onSelect={vi.fn()} />);
    fireEvent.change(screen.getByLabelText('Buscar cliente por nombre'), { target: { value: 'Ana' } });
    fireEvent.click(screen.getByRole('button', { name: 'Buscar clientes' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Sin acceso');
  });

  it('invalida el cliente elegido al editar la búsqueda', async () => {
    buscar.mockResolvedValueOnce({ success: true, data: [{ clienteId: 'c1', nombre: 'Ana' }] });
    const seleccionar = vi.fn();
    render(<SelectorCliente onSelect={seleccionar} />);
    const campo = screen.getByLabelText('Buscar cliente por nombre');
    fireEvent.change(campo, { target: { value: 'Ana' } });
    fireEvent.click(screen.getByRole('button', { name: 'Buscar clientes' }));
    fireEvent.click(await screen.findByRole('button', { name: /Ana.*c1/ }));
    expect(seleccionar).toHaveBeenLastCalledWith('c1');
    fireEvent.change(campo, { target: { value: 'Luis' } });
    expect(seleccionar).toHaveBeenLastCalledWith('');
  });

  it('comunica una búsqueda sin resultados', async () => {
    buscar.mockResolvedValueOnce({ success: true, data: [] });
    render(<SelectorCliente onSelect={vi.fn()} />);
    fireEvent.change(screen.getByLabelText('Buscar cliente por nombre'), { target: { value: 'Nadie' } });
    fireEvent.click(screen.getByRole('button', { name: 'Buscar clientes' }));
    expect(await screen.findByText('No se encontraron clientes.')).toBeInTheDocument();
  });
});
