import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Empleado } from '@/app/models/model';

const actions = vi.hoisted(() => ({ config: vi.fn(), create: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock('@/contexts/auth-context', () => ({ useAuth: () => ({ user: { tenantRole: 'manager' } }) }));
vi.mock('@/features/pago-salario/actions-config-desglose', () => ({ getConfigDesglosePagoAction: actions.config }));
vi.mock('@/features/empleados/actions', () => ({ deleteEmpleadoAction: vi.fn() }));
vi.mock('@/features/pago-salario/actions', () => ({ createPagoSalarioAction: actions.create }));

import { NominaEmpleadoSection } from './nomina-empleado-section';

const empleado = { empleadoId: 'e1', nombre: 'Ana', apellido: 'Pérez', salarioBases: 1920 } as Empleado;

describe('desglose previo del pago', () => {
  beforeEach(() => {
    actions.config.mockReset();
    actions.config.mockResolvedValue({ success: true, data: { tarifaHoraExtra: 1.5, horasMensualesEstandar: 192, monedaPago: 'CUP' } });
  });

  it('calcula con el salario de la ficha y actualiza el neto antes de guardar', async () => {
    render(<NominaEmpleadoSection initialEmpleados={[empleado]} initialPagos={[]} />);
    fireEvent.click(screen.getByRole('button', { name: /realizar pago/i }));
    const dialog = screen.getByRole('dialog');
    await waitFor(() => expect(actions.config).toHaveBeenCalled());
    fireEvent.change(within(dialog).getByLabelText(/salario base/i), { target: { value: '1920' } });
    fireEvent.change(within(dialog).getByLabelText(/horas extras/i), { target: { value: '2' } });
    expect(await within(dialog).findByText(/Horas extra:.*= 30\s*CUP/)).toBeTruthy();
    expect(within(dialog).getByText(/1[.,\s]?950\s*CUP/)).toBeTruthy();
    fireEvent.change(within(dialog).getByLabelText(/salario base/i), { target: { value: '1000' } });
    expect(within(dialog).getByText(/Horas extra:.*= 30\s*CUP/)).toBeTruthy();
    expect(within(dialog).getByText(/1[.,\s]?030\s*CUP/)).toBeTruthy();
  });

  it('usa la configuración personalizada y refleja bonos y deducciones', async () => {
    actions.config.mockResolvedValue({ success: true, data: { tarifaHoraExtra: 2, horasMensualesEstandar: 160, monedaPago: 'USD' } });
    render(<NominaEmpleadoSection initialEmpleados={[empleado]} initialPagos={[]} />);
    fireEvent.click(screen.getByRole('button', { name: /realizar pago/i }));
    const dialog = screen.getByRole('dialog');
    await within(dialog).findByText(/salario de la ficha/i);
    fireEvent.change(within(dialog).getByLabelText(/salario base/i), { target: { value: '1920' } });
    fireEvent.change(within(dialog).getByLabelText(/horas extras/i), { target: { value: '2' } });
    fireEvent.change(within(dialog).getByLabelText(/bonificaciones/i), { target: { value: '100' } });
    fireEvent.change(within(dialog).getByLabelText(/deducciones/i), { target: { value: '20' } });
    expect(within(dialog).getByText(/Horas extra:.*= 48\s*USD/)).toBeTruthy();
    expect(within(dialog).getByText(/Importe neto estimado: 2[.,\s]?048\s*USD/)).toBeTruthy();
    fireEvent.change(within(dialog).getByLabelText(/bonificaciones/i), { target: { value: '' } });
    expect(within(dialog).getByText(/Importe neto estimado: 1[.,\s]?948\s*USD/)).toBeTruthy();
  });

  it('informa si no puede consultar la configuración sin mostrar una cifra inventada', async () => {
    actions.config.mockResolvedValue({ success: false, error: { message: 'Error' } });
    render(<NominaEmpleadoSection initialEmpleados={[empleado]} initialPagos={[]} />);
    fireEvent.click(screen.getByRole('button', { name: /realizar pago/i }));
    expect(await screen.findByText(/no se pudo cargar la configuración/i)).toBeTruthy();
    expect(screen.queryByText(/importe neto estimado/i)).toBeNull();
  });

});
