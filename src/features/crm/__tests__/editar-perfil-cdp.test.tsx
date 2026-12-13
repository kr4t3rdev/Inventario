import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
const state = vi.hoisted(() => ({ actualizar: vi.fn() }));
vi.mock('../actions', () => ({ actualizarPerfilCdpAction: state.actualizar }));
import { EditarPerfilCdp } from '../components/editar-perfil-cdp';

describe('edición CDP sin borrado implícito', () => {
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
});
