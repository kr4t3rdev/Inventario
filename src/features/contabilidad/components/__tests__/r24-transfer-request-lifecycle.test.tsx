import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

const mocks = vi.hoisted(() => ({
  validate: vi.fn(), create: vi.fn(), success: vi.fn(), error: vi.fn(),
}));
vi.mock('@/features/contabilidad/actions', () => ({
  validarTransferenciaAction: mocks.validate, createTransferenciaBancariaAction: mocks.create,
}));
vi.mock('@/lib/sileo-shim', () => ({ sileo: { success: mocks.success, error: mocks.error } }));
vi.mock('@/features/contabilidad/hooks/use-cuentas-bancarias', () => ({
  useCuentasBancarias: () => ({ cuentas: [
    { cuentaId: 'a', nombreBanco: 'Origen', numeroCuenta: '1', saldo: 100, moneda: 'CUP', isActive: true },
    { cuentaId: 'b', nombreBanco: 'Destino', numeroCuenta: '2', saldo: 0, moneda: 'CUP', isActive: true },
  ] }),
}));
vi.mock('@/components/ui/select', async () => {
  const R = await import('react');
  type NodeProps = { value?: string; children?: React.ReactNode };
  const SelectItem = ({ value, children }: NodeProps) => <option value={value}>{children}</option>;
  const items = (children: React.ReactNode): React.ReactNode[] =>
    R.Children.toArray(children).flatMap(child => {
      if (!R.isValidElement<NodeProps>(child)) return [];
      return child.type === SelectItem
        ? [<option key={child.props.value} value={child.props.value}>{child.props.value}</option>]
        : items(child.props.children);
    });
  return {
    Select: ({ children, value, onValueChange }: NodeProps & { onValueChange: (value: string) => void }) =>
      <select value={value ?? ''} onChange={e => onValueChange(e.target.value)}><option value="" />{items(children)}</select>,
    SelectItem,
    SelectContent: ({ children }: NodeProps) => <>{children}</>,
    SelectTrigger: ({ children }: NodeProps) => <>{children}</>,
    SelectValue: () => null,
  };
});
import { TransferenciaBancariaForm } from '../transferencia-bancaria-form';

function fill() {
  fireEvent.change(screen.getAllByRole('combobox')[0], { target: { value: 'a' } });
  fireEvent.change(screen.getAllByRole('combobox')[1], { target: { value: 'b' } });
  fireEvent.change(screen.getByPlaceholderText('0.00'), { target: { value: '70' } });
  fireEvent.change(screen.getByPlaceholderText(/Ej: Reposición/), { target: { value: 'Prueba' } });
}

async function submit() {
  const button = () => screen.getByRole('button', { name: 'Validar Transferencia' });
  await waitFor(() => expect(button()).toBeEnabled());
  fireEvent.click(button());
}

describe('R24 transferencia, resultado e intención', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.validate.mockResolvedValue({ success: true, data: { saldoSuficiente: true } });
  });

  it('#113 no anuncia éxito ni borra datos tras un rechazo de negocio', async () => {
    mocks.create.mockResolvedValueOnce({ success: false, error: { message: 'Saldo insuficiente' } });
    const onSuccess = vi.fn();
    render(<TransferenciaBancariaForm onSuccess={onSuccess} />);
    fill();
    await submit();
    await waitFor(() => expect(mocks.error).toHaveBeenCalledWith({ title: 'Saldo insuficiente' }));
    expect(mocks.success).not.toHaveBeenCalled();
    expect(onSuccess).not.toHaveBeenCalled();
    expect(screen.getByPlaceholderText('0.00')).toHaveValue(70);
  });

  it('#114 conserva la clave de un reintento y genera otra al completar una intención', async () => {
    mocks.create.mockRejectedValueOnce(new Error('Respuesta perdida'))
      .mockResolvedValue({ success: true, data: {} });
    const onSuccess = vi.fn();
    render(<TransferenciaBancariaForm onSuccess={onSuccess} />);
    fill();
    await submit();
    await waitFor(() => expect(mocks.error).toHaveBeenCalled());
    const firstKey = mocks.create.mock.calls[0][0].idempotencyKey;
    expect(firstKey).toEqual(expect.any(String));
    await submit();
    await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(1));
    expect(mocks.create.mock.calls[1][0].idempotencyKey).toBe(firstKey);
    expect(mocks.validate).toHaveBeenCalledTimes(1);
    fill();
    await submit();
    await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(2));
    expect(mocks.create.mock.calls[2][0].idempotencyKey).not.toBe(firstKey);
  });

  it('#114 crea intención distinta cuando se modifica el importe tras el rechazo', async () => {
    mocks.create.mockRejectedValue(new Error('No confirmado'));
    render(<TransferenciaBancariaForm />);
    fill();
    await submit();
    await waitFor(() => expect(mocks.error).toHaveBeenCalledTimes(1));
    fireEvent.change(screen.getByPlaceholderText('0.00'), { target: { value: '60' } });
    await submit();
    await waitFor(() => expect(mocks.error).toHaveBeenCalledTimes(2));
    expect(mocks.create.mock.calls[0][0].idempotencyKey).toEqual(expect.any(String));
    expect(mocks.create.mock.calls[1][0].idempotencyKey).not.toBe(mocks.create.mock.calls[0][0].idempotencyKey);
  });
});
