import { describe, expect, it, vi } from 'vitest';
import EditarGastoDEPage from './page';

vi.mock('@/features/gastosDE/actions', () => ({
  getGastoDEByIdAction: vi.fn().mockResolvedValue({
    success: true,
    data: {
      gastosDEId: 'gasto-1',
      empleadoId: 'empleado-1',
      proveedorId: 'proveedor-1',
    },
  }),
}));

vi.mock('@/features/vendors/actions', () => ({
  getVendorsAction: vi.fn().mockResolvedValue({ success: true, data: [] }),
}));

vi.mock('@/features/gastosDE', () => ({
  GastoDEForm: () => null,
}));

describe('EditarGastoDEPage', () => {
  it('envía al formulario las relaciones guardadas del gasto', async () => {
    const page = await EditarGastoDEPage({ params: Promise.resolve({ id: 'gasto-1' }) });
    const form = page.props.children[1];

    expect(form.props.initialData).toMatchObject({
      empleadoId: 'empleado-1',
      proveedorId: 'proveedor-1',
    });
  });
});
