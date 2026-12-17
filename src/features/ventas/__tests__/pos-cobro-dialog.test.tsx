/**
 * @description Tests del diálogo de cobro del POS (VC-T3): método de pago,
 * recibido solo cuando aplica, vuelto en vivo y bloqueo de cobro insuficiente.
 */
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { PosCobroDialog } from '@/features/ventas/components/pos-cobro-dialog';

const base = {
	open: true,
	onOpenChange: vi.fn(),
	total: 4800,
	isProcessing: false,
};

describe('PosCobroDialog (VC-T3)', () => {
	beforeEach(() => vi.clearAllMocks());

	it('con efectivo muestra recibido y calcula el vuelto en vivo', () => {
		const onConfirm = vi.fn();
		render(<PosCobroDialog {...base} onConfirm={onConfirm} />);
		// efectivo es el método por defecto
		const recibido = screen.getByLabelText(/monto recibido/i);
		fireEvent.change(recibido, { target: { value: '5000' } });
		expect(screen.getByText(/vuelto/i)).toHaveTextContent('200');
		const btn = screen.getByRole('button', { name: /cobrar/i });
		expect(btn).not.toBeDisabled();
		fireEvent.click(btn);
		expect(onConfirm).toHaveBeenCalledWith(
			expect.objectContaining({
				metodoPago: 'EFECTIVO',
				montoEfectivo: 4800,
				montoRecibidoEfectivo: 5000,
			}),
		);
	});

	it('bloquea el cobro si el recibido no alcanza', () => {
		render(<PosCobroDialog {...base} onConfirm={vi.fn()} />);
		const recibido = screen.getByLabelText(/monto recibido/i);
		fireEvent.change(recibido, { target: { value: '4000' } });
		const btn = screen.getByRole('button', { name: /cobrar/i });
		expect(btn).toBeDisabled();
		expect(screen.getByText(/insuficiente/i)).toBeInTheDocument();
	});

	it('bloquea el cobro sin recibido capturado', () => {
		render(<PosCobroDialog {...base} onConfirm={vi.fn()} />);
		const btn = screen.getByRole('button', { name: /cobrar/i });
		expect(btn).toBeDisabled();
	});

	it('sin input de recibido para tarjeta', () => {
		render(<PosCobroDialog {...base} onConfirm={vi.fn()} />);
		const metodo = screen.getByLabelText(/método de pago/i);
		fireEvent.change(metodo, { target: { value: 'TARJETA' } });
		expect(screen.queryByLabelText(/monto recibido/i)).not.toBeInTheDocument();
		const btn = screen.getByRole('button', { name: /cobrar/i });
		expect(btn).not.toBeDisabled();
	});

	it('bloquea caja más banco en factura y permite corregir el desglose', () => {
		render(<PosCobroDialog {...base} clienteIdentificado onConfirm={vi.fn()} />);
		fireEvent.change(screen.getByLabelText(/método de pago/i), { target: { value: 'MIXTO' } });
		fireEvent.change(screen.getByLabelText(/monto efectivo/i), { target: { value: '2000' } });
		fireEvent.change(screen.getByLabelText(/monto tarjeta/i), { target: { value: '2800' } });
		fireEvent.change(screen.getByLabelText(/monto recibido/i), { target: { value: '4800' } });
		const btn = screen.getByRole('button', { name: /cobrar/i });
		expect(btn).toBeDisabled();
		expect(screen.getByText(/combinar efectivo/i)).toBeVisible();
		fireEvent.change(screen.getByLabelText(/monto tarjeta/i), { target: { value: '0' } });
		fireEvent.change(screen.getByLabelText(/monto efectivo/i), { target: { value: '4800' } });
		expect(btn).not.toBeDisabled();
	});

	it('MIXTO completo: suma correcta y recibido suficiente → confirma con desglose', () => {
		const onConfirm = vi.fn();
		render(<PosCobroDialog {...base} onConfirm={onConfirm} />);
		fireEvent.change(screen.getByLabelText(/método de pago/i), { target: { value: 'MIXTO' } });
		fireEvent.change(screen.getByLabelText(/monto efectivo/i), { target: { value: '2000' } });
		fireEvent.change(screen.getByLabelText(/monto tarjeta/i), { target: { value: '2800' } });
		fireEvent.change(screen.getByLabelText(/monto transferencia/i), { target: { value: '0' } });
		fireEvent.change(screen.getByLabelText(/monto recibido/i), { target: { value: '2500' } });
		const btn = screen.getByRole('button', { name: /cobrar/i });
		expect(btn).not.toBeDisabled();
		fireEvent.click(btn);
		expect(onConfirm).toHaveBeenCalledWith(
			expect.objectContaining({
				metodoPago: 'MIXTO',
				montoEfectivo: 2000,
				montoTarjeta: 2800,
				montoRecibidoEfectivo: 2500,
			}),
		);
	});

	it('MIXTO valida que el desglose sume el total', () => {
		render(<PosCobroDialog {...base} onConfirm={vi.fn()} />);
		fireEvent.change(screen.getByLabelText(/método de pago/i), { target: { value: 'MIXTO' } });
		fireEvent.change(screen.getByLabelText(/monto efectivo/i), { target: { value: '2000' } });
		fireEvent.change(screen.getByLabelText(/monto tarjeta/i), { target: { value: '2000' } });
		const btn = screen.getByRole('button', { name: /cobrar/i });
		expect(btn).toBeDisabled();
		expect(screen.getByText(/la suma de los montos debe ser igual/i)).toBeInTheDocument();
	});
});

describe('cupón cotizado antes del cobro POS', () => {
	it('exige cotización, confirma el neto una sola vez y no reutiliza una cotización editada', async () => {
		const cotizarCupon = vi.fn().mockResolvedValue({ success: true, data: { total: 4300, descuentoCupon: 500 } });
		const onConfirm = vi.fn();
		render(<PosCobroDialog {...base} onConfirm={onConfirm} cotizarCupon={cotizarCupon} />);
		fireEvent.change(screen.getByLabelText(/código de cupón/i), { target: { value: ' vip ' } });
		fireEvent.change(screen.getByLabelText(/método de pago/i), { target: { value: 'TARJETA' } });
		const cobrar = screen.getByRole('button', { name: /^cobrar$/i });
		expect(cobrar).toBeDisabled();
		fireEvent.click(screen.getByRole('button', { name: /validar cupón/i }));
		await waitFor(() => expect(cobrar).not.toBeDisabled());
		expect(cotizarCupon).toHaveBeenCalledWith('VIP');
		expect(screen.getByText(/descuento de cupón/i)).toHaveTextContent('500');
		fireEvent.change(screen.getByLabelText(/código de cupón/i), { target: { value: 'OTRO' } });
		expect(cobrar).toBeDisabled();
		fireEvent.click(screen.getByRole('button', { name: /validar cupón/i }));
		await waitFor(() => expect(cobrar).not.toBeDisabled());
		fireEvent.click(cobrar);
		fireEvent.click(cobrar);
		expect(onConfirm).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
			cuponCodigo: 'OTRO', montoTarjeta: 4300,
		}));
	});
});

describe('política de caja en la cotización', () => {
	it('rechazo estricto bloquea el cobro y la cotización tolerante informa que no aplica descuento', async () => {
		const cotizarCupon = vi.fn()
			.mockResolvedValueOnce({ success: false, error: { code: 'CUPON_INVALIDO', message: 'Cupón no válido' } })
			.mockResolvedValueOnce({ success: true, data: { total: 4800, descuentoCupon: 0 } });
		const onConfirm = vi.fn();
		render(<PosCobroDialog {...base} onConfirm={onConfirm} cotizarCupon={cotizarCupon} />);
		fireEvent.change(screen.getByLabelText(/código de cupón/i), { target: { value: 'VIP' } });
		fireEvent.change(screen.getByLabelText(/método de pago/i), { target: { value: 'TRANSFERENCIA' } });
		fireEvent.click(screen.getByRole('button', { name: /validar cupón/i }));
		expect(await screen.findByRole('alert')).toHaveTextContent('No se pudo aplicar el cupón. Revisa el código o retíralo para continuar');
		const cobrar = screen.getByRole('button', { name: /^cobrar$/i });
		expect(cobrar).toBeDisabled();
		fireEvent.click(cobrar);
		expect(onConfirm).not.toHaveBeenCalled();
		fireEvent.click(screen.getByRole('button', { name: /validar cupón/i }));
		await waitFor(() => expect(cobrar).not.toBeDisabled());
		expect(screen.getByRole('status')).toHaveTextContent('El cupón no se aplicó. El total se mantiene sin descuento');
		fireEvent.click(cobrar);
		expect(onConfirm).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
			cuponCodigo: 'VIP', montoTransferencia: 4800,
		}));
	});
});

describe('D1: recuperación explícita del cupón', () => {
	it('sin cliente, explica el rechazo estricto y permite retirar el código sin cobrar de más', async () => {
		const cotizarCupon = vi.fn().mockResolvedValue({
			success: false, error: { code: 'CUPON_INVALIDO', message: 'detalle interno' },
		});
		const onConfirm = vi.fn();
		render(<PosCobroDialog {...base} clienteIdentificado={false} onConfirm={onConfirm} cotizarCupon={cotizarCupon} />);
		fireEvent.change(screen.getByLabelText(/método de pago/i), { target: { value: 'TARJETA' } });
		fireEvent.change(screen.getByLabelText(/código de cupón/i), { target: { value: 'VIP' } });
		fireEvent.click(screen.getByRole('button', { name: /validar cupón/i }));
		expect(await screen.findByRole('alert')).toHaveTextContent('Selecciona un cliente para aplicar el cupón');
		const cobrar = screen.getByRole('button', { name: /^cobrar$/i });
		expect(cobrar).toBeDisabled();
		fireEvent.click(screen.getByRole('button', { name: /retirar cupón/i }));
		expect(screen.queryByRole('alert')).not.toBeInTheDocument();
		expect(cobrar).not.toBeDisabled();
		fireEvent.click(cobrar);
		expect(onConfirm).toHaveBeenCalledTimes(1);
		expect(onConfirm.mock.calls[0][0]).not.toHaveProperty('cuponCodigo');
		expect(onConfirm.mock.calls[0][0]).toMatchObject({ montoTarjeta: 4800 });
	});

	it('retirar un cupón válido restaura el total y exige completar el pago bruto', async () => {
		const cotizarCupon = vi.fn().mockResolvedValue({ success: true, data: { total: 4300, descuentoCupon: 500 } });
		render(<PosCobroDialog {...base} onConfirm={vi.fn()} cotizarCupon={cotizarCupon} />);
		fireEvent.change(screen.getByLabelText(/código de cupón/i), { target: { value: 'VIP' } });
		fireEvent.change(screen.getByLabelText(/monto recibido/i), { target: { value: '4300' } });
		fireEvent.click(screen.getByRole('button', { name: /validar cupón/i }));
		const cobrar = screen.getByRole('button', { name: /^cobrar$/i });
		await waitFor(() => expect(cobrar).not.toBeDisabled());
		fireEvent.click(screen.getByRole('button', { name: /retirar cupón/i }));
		expect(cobrar).toBeDisabled();
		expect(screen.getByText(/insuficiente/i)).toBeInTheDocument();
	});
});

it('cashback muestra puntos estimados sin descontar dinero y confirma esa cotización', async () => {
  const cotizarCupon = vi.fn().mockResolvedValue({ success: true, data: { total: 4800, descuentoCupon: 0, cashbackPuntos: 200 } });
  const onConfirm = vi.fn();
  render(<PosCobroDialog {...base} onConfirm={onConfirm} cotizarCupon={cotizarCupon} />);
  fireEvent.change(screen.getByLabelText(/método de pago/i), { target: { value: 'TARJETA' } });
  fireEvent.change(screen.getByLabelText(/código de cupón/i), { target: { value: 'CASH' } });
  fireEvent.click(screen.getByRole('button', { name: /validar cupón/i }));
  expect(await screen.findByRole('status')).toHaveTextContent('200 puntos estimados de cashback');
  expect(screen.getByRole('status')).toHaveTextContent('El total se mantiene sin descuento');
  fireEvent.click(screen.getByRole('button', { name: /^cobrar$/i }));
  expect(onConfirm).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    cuponCodigo: 'CASH', cashbackPuntosEsperados: 200, montoTarjeta: 4800,
  }));
});

it('factura diferida confirma el neto del cupón a crédito, sin capturar efectivo', async () => {
  const onConfirm = vi.fn();
  const cotizarCupon = vi.fn().mockResolvedValue({ success: true, data: { total: 900, descuentoCupon: 100 } });
  render(<PosCobroDialog open onOpenChange={vi.fn()} total={1000} onConfirm={onConfirm}
    clienteIdentificado soloCredito cotizarCupon={cotizarCupon} />);
  expect(screen.queryByLabelText(/monto recibido/i)).not.toBeInTheDocument();
  fireEvent.change(screen.getByLabelText(/código de cupón/i), { target: { value: 'VIP' } });
  fireEvent.click(screen.getByRole('button', { name: /^validar cupón$/i }));
  const confirmar = screen.getByRole('button', { name: /confirmar a crédito/i });
  await waitFor(() => expect(confirmar).toBeEnabled());
  fireEvent.click(confirmar);
  expect(onConfirm).toHaveBeenCalledWith(expect.objectContaining({
    cuponCodigo: 'VIP', metodoPago: 'CREDITO', montoCredito: 900,
    montoEfectivo: null, montoRecibidoEfectivo: null,
  }));
});
