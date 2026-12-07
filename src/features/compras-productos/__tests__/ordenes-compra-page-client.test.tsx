import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

vi.mock('@/features/compras-productos/actions-oc', () => ({
  createOrdenCompraAction: vi.fn(),
  confirmarOrdenCompraAction: vi.fn(),
  registrarRecepcionAction: vi.fn(),
  cancelarOrdenCompraAction: vi.fn(),
}));
vi.mock('@/features/inventario/actions-putaway', () => ({
  getUbicacionSugeridaPutawayAction: vi.fn(),
}));
vi.mock('@/features/inventario/actions-ubicaciones', () => ({
  getUbicacionesHijasAction: vi.fn(),
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

import {
  cancelarOrdenCompraAction,
  confirmarOrdenCompraAction,
  createOrdenCompraAction,
  registrarRecepcionAction,
} from '@/features/compras-productos/actions-oc';
import { OrdenesCompraPageClient } from '@/features/compras-productos/components/ordenes-compra-page-client';
import { getUbicacionSugeridaPutawayAction } from '@/features/inventario/actions-putaway';
import { getUbicacionesHijasAction } from '@/features/inventario/actions-ubicaciones';

/**
 * @description Primer argumento de la n-esima llamada de un mock tipado.
 *
 * `mock.calls` se tipa como `unknown[][]`, de modo que llamar directamente a
 * `calls[n][0].propiedad` falla con TS2532. El helper acota esa lectura y
 * devuelve el tipo del valor realmente registrado (el payload), evitando el
 * envoltorio ActionResponse. Las aserciones previas de `toHaveBeenCalledTimes`
 * garantizan la llamada.
 *
 * @param {Mock} mock - Mock tipado con `vi.mocked`.
 * @param {number} index - Indice de la llamada.
 * @returns {Arg} Primer argumento de esa llamada.
 */
function mockArgAt<Mock extends (...args: never[]) => unknown, Arg = Parameters<Mock>[0]>(
  mock: Mock,
  index: number,
): NonNullable<Arg> {
  const call = (mock as unknown as { mock: { calls: unknown[][] } }).mock.calls[index];
  if (!call) throw new Error(`El mock no registro la llamada ${index}`);
  const first = call[0];
  if (first === undefined) throw new Error(`La llamada ${index} no tiene argumentos`);
  return first as NonNullable<Arg>;
}

const props = {
  vendors: [{ vendorId: 'ven-1', nombre: 'Proveedor 1' }],
  products: [{ id: 'prod-1', nombre: 'Producto 1' }],
  orders: [],
};

describe('OrdenesCompraPageClient', () => {
  beforeEach(() => vi.clearAllMocks());

  it('envía código y vencimiento del lote al registrar una recepción', async () => {
    vi.mocked(registrarRecepcionAction).mockResolvedValue({ success: true, data: {} } as any);
    render(<OrdenesCompraPageClient {...props} canUseLotTracking orders={[{
      id: 'oc-1', estado: 'CONFIRMADA', proveedor: { nombre: 'Proveedor 1' },
      items: [{ id: 'item-1', productoId: 'prod-1', producto: { id: 'prod-1', nombre: 'Producto 1' }, cantidadPedida: 5, cantidadRecibida: 0, precioUnitario: 20 }],
      createdAt: new Date().toISOString(), total: 100,
    }]} />);

    fireEvent.click(screen.getByRole('button', { name: /recibir/i }));
    fireEvent.change(screen.getByLabelText(/cantidad a recibir/i), { target: { value: '2' } });
    fireEvent.change(screen.getByLabelText(/código de lote/i), { target: { value: 'QA-LOT-001' } });
    fireEvent.change(screen.getByLabelText(/fecha de vencimiento/i), { target: { value: '2027-01-31' } });
    fireEvent.click(screen.getByRole('button', { name: /guardar recepción/i }));

    await waitFor(() => expect(registrarRecepcionAction).toHaveBeenCalledWith(expect.objectContaining({
      items: [{
        ordenItemId: 'item-1',
        cantidad: 2,
        codigoLote: 'QA-LOT-001',
        fechaVencimiento: new Date('2027-01-31T00:00:00.000Z'),
      }],
    })));
  });

  it('muestra la sugerencia y permite elegir otra hoja para la recepción', async () => {
    vi.mocked(getUbicacionSugeridaPutawayAction).mockResolvedValue({
      success: true,
      data: { ubicacionId: 'hoja-1', nombre: 'A-01', almacenId: 'alm-1', alcance: 'PRODUCTO' },
    } as never);
    vi.mocked(getUbicacionesHijasAction).mockResolvedValue({
      success: true,
      data: [{ id: 'hoja-1', nombre: 'A-01', parentId: null }, { id: 'hoja-2', nombre: 'B-01', parentId: null }],
    } as never);
    vi.mocked(registrarRecepcionAction).mockResolvedValue({ success: true, data: {} } as any);
    render(<OrdenesCompraPageClient {...props} canUseAdvancedLocations orders={[{
      id: 'oc-1', estado: 'CONFIRMADA', proveedor: { nombre: 'Proveedor 1' },
      items: [{ id: 'item-1', productoId: 'prod-1', producto: { id: 'prod-1', nombre: 'Producto 1', almacenId: 'alm-1' }, cantidadPedida: 5, cantidadRecibida: 0, precioUnitario: 20 }],
      createdAt: new Date().toISOString(), total: 100,
    }]} />);

    fireEvent.click(screen.getByRole('button', { name: /recibir/i }));
    expect(await screen.findByText(/Sugerencia: A-01/i)).toBeInTheDocument();
    const location = screen.getByLabelText(/ubicación de destino/i);
    expect(location).toHaveValue('hoja-1');
    fireEvent.change(location, { target: { value: 'hoja-2' } });
    fireEvent.change(screen.getByLabelText(/cantidad a recibir/i), { target: { value: '2' } });
    fireEvent.click(screen.getByRole('button', { name: /guardar recepción/i }));

    await waitFor(() => expect(registrarRecepcionAction).toHaveBeenCalledWith(expect.objectContaining({
      items: [{ ordenItemId: 'item-1', cantidad: 2, ubicacionHijaId: 'hoja-2' }],
    })));
  });

  it('muestra fallback si no hay sugerencia y comunica errores de consulta', async () => {
    vi.mocked(getUbicacionSugeridaPutawayAction).mockResolvedValue({ success: true, data: null } as never);
    vi.mocked(getUbicacionesHijasAction).mockResolvedValue({ success: true, data: [] } as never);
    render(<OrdenesCompraPageClient {...props} canUseAdvancedLocations orders={[{
      id: 'oc-1', estado: 'CONFIRMADA', items: [{ id: 'item-1', productoId: 'prod-1', producto: { nombre: 'Producto 1' }, cantidadPedida: 5, cantidadRecibida: 0, precioUnitario: 20 }], createdAt: '', total: 100,
    }]} />);
    fireEvent.click(screen.getByRole('button', { name: /recibir/i }));
    expect(await screen.findByText(/No hay una sugerencia/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /cerrar/i }));
    vi.mocked(getUbicacionesHijasAction).mockResolvedValue({ success: false, error: { message: 'Error consultando ubicaciones' } } as never);
    fireEvent.click(screen.getByRole('button', { name: /recibir/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Error consultando ubicaciones');
  });

  it('crea una orden con la línea capturada', async () => {
    vi.mocked(createOrdenCompraAction).mockResolvedValue({ success: true, data: {} } as any);
    render(<OrdenesCompraPageClient {...props} />);
    fireEvent.change(screen.getByLabelText(/proveedor/i), { target: { value: 'ven-1' } });
    fireEvent.change(screen.getByLabelText(/producto/i), { target: { value: 'prod-1' } });
    fireEvent.change(screen.getByLabelText(/cantidad/i), { target: { value: '5' } });
    fireEvent.change(screen.getByLabelText(/precio unitario/i), { target: { value: '20' } });
    fireEvent.click(screen.getByRole('button', { name: /crear orden/i }));

    await waitFor(() => expect(createOrdenCompraAction).toHaveBeenCalledWith({
      proveedorId: 'ven-1',
      items: [{ productoId: 'prod-1', cantidadPedida: 5, precioUnitario: 20 }],
    }));
  });

  it('permite guardar sin precio manual y solicita el precio del proveedor', async () => {
    vi.mocked(createOrdenCompraAction).mockResolvedValue({ success: true, data: {} } as never);
    render(<OrdenesCompraPageClient {...props} />);
    fireEvent.change(screen.getByLabelText(/proveedor/i), { target: { value: 'ven-1' } });
    fireEvent.change(screen.getByLabelText(/producto/i), { target: { value: 'prod-1' } });
    fireEvent.change(screen.getByLabelText(/cantidad/i), { target: { value: '1' } });
    expect(screen.getByLabelText(/precio unitario/i)).not.toBeRequired();
    fireEvent.click(screen.getByRole('button', { name: /crear orden/i }));
    await waitFor(() => expect(createOrdenCompraAction).toHaveBeenCalledWith({
      proveedorId: 'ven-1',
      items: [{ productoId: 'prod-1', cantidadPedida: 1 }],
    }));
  });

  it('confirma, recibe y cancela acciones sobre órdenes existentes', async () => {
    vi.mocked(confirmarOrdenCompraAction).mockResolvedValue({ success: true, data: {} } as any);
    vi.mocked(registrarRecepcionAction).mockResolvedValue({ success: true, data: {} } as any);
    vi.mocked(cancelarOrdenCompraAction).mockResolvedValue({ success: true, data: {} } as any);
    render(<OrdenesCompraPageClient {...props} orders={[{
      id: 'oc-1', estado: 'CONFIRMADA', proveedor: { nombre: 'Proveedor 1' },
      items: [{ id: 'item-1', producto: { nombre: 'Producto 1' }, cantidadPedida: 10, cantidadRecibida: 0, precioUnitario: 20 }],
      createdAt: new Date().toISOString(), total: 200,
    }]} />);

    fireEvent.click(screen.getByRole('button', { name: /recibir/i }));
    fireEvent.change(screen.getByLabelText(/cantidad a recibir/i), { target: { value: '6' } });
    fireEvent.click(screen.getByRole('button', { name: /guardar recepción/i }));
    await waitFor(() => {
      expect(registrarRecepcionAction).toHaveBeenCalledWith({
        ordenId: 'oc-1',
        claveIdempotencia: expect.any(String),
        items: [{ ordenItemId: 'item-1', cantidad: 6 }],
      });
    });

    fireEvent.click(screen.getByRole('button', { name: /cancelar/i }));
    await waitFor(() => {
      expect(cancelarOrdenCompraAction).toHaveBeenCalledWith('oc-1');
    });
  });

  it('crea una orden con varias líneas', async () => {
    vi.mocked(createOrdenCompraAction).mockResolvedValue({ success: true, data: {} } as any);
    render(<OrdenesCompraPageClient {...props} products={[
      { id: 'prod-1', nombre: 'Producto 1' },
      { id: 'prod-2', nombre: 'Producto 2' },
    ]} />);
    fireEvent.change(screen.getByLabelText(/proveedor/i), { target: { value: 'ven-1' } });
    fireEvent.change(screen.getByLabelText(/^producto 1$/i), { target: { value: 'prod-1' } });
    fireEvent.change(screen.getByLabelText(/^cantidad 1$/i), { target: { value: '5' } });
    fireEvent.change(screen.getByLabelText(/^precio unitario 1$/i), { target: { value: '20' } });
    fireEvent.click(screen.getByRole('button', { name: /agregar línea/i }));
    fireEvent.change(screen.getByLabelText(/^producto 2$/i), { target: { value: 'prod-2' } });
    fireEvent.change(screen.getByLabelText(/^cantidad 2$/i), { target: { value: '3' } });
    fireEvent.change(screen.getByLabelText(/^precio unitario 2$/i), { target: { value: '7' } });
    fireEvent.click(screen.getByRole('button', { name: /crear orden/i }));

    await waitFor(() => expect(createOrdenCompraAction).toHaveBeenCalledWith({
      proveedorId: 'ven-1',
      items: [
        { productoId: 'prod-1', cantidadPedida: 5, precioUnitario: 20 },
        { productoId: 'prod-2', cantidadPedida: 3, precioUnitario: 7 },
      ],
    }));
  });

  it('recibe una línea distinta de la primera y conserva el panel si falla', async () => {
    vi.mocked(registrarRecepcionAction).mockResolvedValue({
      success: false, error: { message: 'La recepción excede el pendiente' },
    } as any);
    render(<OrdenesCompraPageClient {...props} orders={[{
      id: 'oc-1', estado: 'PARCIAL', proveedor: { nombre: 'Proveedor 1' },
      items: [
        { id: 'item-1', producto: { nombre: 'Producto 1' }, cantidadPedida: 10, cantidadRecibida: 10, precioUnitario: 20 },
        { id: 'item-2', producto: { nombre: 'Producto 2' }, cantidadPedida: 5, cantidadRecibida: 1, precioUnitario: 20 },
      ],
      createdAt: new Date().toISOString(), total: 200,
    }]} />);

    fireEvent.click(screen.getByRole('button', { name: /recibir/i }));
    fireEvent.change(screen.getByLabelText(/línea de orden/i), { target: { value: 'item-2' } });
    fireEvent.change(screen.getByLabelText(/cantidad a recibir/i), { target: { value: '9' } });
    fireEvent.click(screen.getByRole('button', { name: /guardar recepción/i }));

    await waitFor(() => {
      expect(registrarRecepcionAction).toHaveBeenCalledWith(expect.objectContaining({
        items: [{ ordenItemId: 'item-2', cantidad: 9 }],
      }));
      expect(screen.getByRole('alert')).toHaveTextContent('La recepción excede el pendiente');
      expect(screen.getByLabelText(/cantidad a recibir/i)).toBeInTheDocument();
    });
  });

  it('reutiliza la misma clave al reintentar una recepción fallida', async () => {
    vi.mocked(registrarRecepcionAction).mockResolvedValue({
      success: false, error: { message: 'Respuesta ambigua' },
    } as any);
    render(<OrdenesCompraPageClient {...props} orders={[{
      id: 'oc-1', estado: 'CONFIRMADA', proveedor: { nombre: 'Proveedor 1' },
      items: [
        { id: 'item-1', producto: { nombre: 'Producto 1' }, cantidadPedida: 10, cantidadRecibida: 0, precioUnitario: 20 },
      ],
      createdAt: new Date().toISOString(), total: 200,
    }]} />);

    fireEvent.click(screen.getByRole('button', { name: /recibir/i }));
    fireEvent.change(screen.getByLabelText(/cantidad a recibir/i), { target: { value: '4' } });
    fireEvent.click(screen.getByRole('button', { name: /guardar recepción/i }));
    await waitFor(() => expect(registrarRecepcionAction).toHaveBeenCalledTimes(1));
    const firstKey = mockArgAt(vi.mocked(registrarRecepcionAction), 0).claveIdempotencia;

    fireEvent.click(screen.getByRole('button', { name: /guardar recepción/i }));
    await waitFor(() => expect(registrarRecepcionAction).toHaveBeenCalledTimes(2));
    expect(mockArgAt(vi.mocked(registrarRecepcionAction), 1).claveIdempotencia).toBe(firstKey);
  });

  it('oculta crear y cancelar sin permiso de órdenes y recibir sin permiso de recepciones', () => {
    render(<OrdenesCompraPageClient {...props} canManageOrders={false} canReceive={false} orders={[{
      id: 'oc-1', estado: 'CONFIRMADA', proveedor: { nombre: 'Proveedor 1' },
      items: [{ id: 'item-1', producto: { nombre: 'Producto 1' }, cantidadPedida: 10, cantidadRecibida: 0, precioUnitario: 20 }],
      createdAt: new Date().toISOString(), total: 200,
    }]} />);

    expect(screen.queryByRole('button', { name: /crear orden/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /recibir/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /cancelar/i })).not.toBeInTheDocument();
  });
});
