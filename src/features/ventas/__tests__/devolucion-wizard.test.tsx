import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { getDevolucionContextoAction, registrarDevolucionAction } from '../actions-devoluciones';
import { DevolucionWizard } from '../components/devolucion-wizard';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock('../actions-devoluciones', () => ({
  getDevolucionContextoAction: vi.fn(), registrarDevolucionAction: vi.fn(),
}));

it('muestra el residuo de centavos de la devolución final igual al cálculo fiscal', async () => {
  vi.mocked(getDevolucionContextoAction).mockResolvedValue({ success: true, data: {
    venta: { descuento: 1, cliente: { clienteId: 'c1' } },
    items: [{ ventaItemId: 'v1', nombre: 'Café', cantidadVendida: 3, yaDevuelto: 2, disponible: 1, precioUnitario: 100, total: 300 }],
    descuentoYaDevuelto: 0, saldoCxc: 0, hayTurnoAbierto: true,
  } } as never);
  vi.mocked(registrarDevolucionAction).mockResolvedValue({ success: true } as never);
  render(<DevolucionWizard ventaId="venta1" open onOpenChange={vi.fn()} />);
  fireEvent.change(await screen.findByRole('spinbutton', { name: 'Cantidad a devolver de Café' }), { target: { value: '1' } });
  expect(screen.getByText(/Total a devolver:/)).toHaveTextContent(/99,00\s+CUP/);
  expect(screen.getByText(/de descuento prorrateado/)).toHaveTextContent(/1,00\s+CUP/);
});

it('permite devolver mercancía gratuita sin turno ni cliente, sin reembolso inventado', async () => {
  vi.mocked(getDevolucionContextoAction).mockResolvedValue({ success: true, data: {
    venta: { descuento: 100, cliente: null },
    items: [{ ventaItemId: 'v1', nombre: 'Café', cantidadVendida: 1, yaDevuelto: 0, disponible: 1, precioUnitario: 100, total: 100 }],
    descuentoYaDevuelto: 0, saldoCxc: 0, hayTurnoAbierto: false,
  } } as never);
  vi.mocked(registrarDevolucionAction).mockResolvedValue({ success: true } as never);
  render(<DevolucionWizard ventaId="venta1" open onOpenChange={vi.fn()} />);
  const cantidad = await screen.findByRole('spinbutton', { name: 'Cantidad a devolver de Café' });
  const boton = screen.getByRole('button', { name: 'Registrar devolución' });
  expect(boton).toBeDisabled();
  fireEvent.change(cantidad, { target: { value: '1' } });
  fireEvent.change(screen.getByLabelText('Motivo'), { target: { value: 'Retorno gratuito' } });
  expect(screen.getByText(/Total a devolver:/)).toHaveTextContent(/0,00\s+CUP/);
  expect(screen.queryByText('Destino del excedente')).not.toBeInTheDocument();
  expect(boton).toBeEnabled();
  fireEvent.click(boton);
  await waitFor(() => expect(registrarDevolucionAction).toHaveBeenCalledWith(expect.objectContaining({
    ventaId: 'venta1', items: [{ ventaItemId: 'v1', cantidad: 1 }], preferenciaFinanciera: 'SALDO_FAVOR',
  })));
});
