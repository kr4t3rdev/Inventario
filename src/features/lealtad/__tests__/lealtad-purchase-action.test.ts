import { beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('@/lib/server-actions/get-current-user');
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/prisma', () => ({ prisma: {} }));
vi.mock('@/features/ventas/services/lealtad-integration', () => ({ acumularPuntosPorCompraVenta: vi.fn() }));
import { getCurrentUser } from '@/lib/server-actions/get-current-user';
import { acumularPuntosPorCompraVenta } from '@/features/ventas/services/lealtad-integration';
import { acumularPuntosPorCompraAction } from '../actions';

const user = { userId: 'u1', tenantId: 't1', role: 'manager', tenantRole: 'manager', isActive: true,
  planFeatures: { 'lealtad-programa': true }, permissions: new Set(['ventas.venta.registrar']) };
const input = { clienteId: 'c1', ventaId: 'v1', totalCompra: 999999, tenantId: 'otro' };
beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getCurrentUser).mockResolvedValue(user as never);
  vi.mocked(acumularPuntosPorCompraVenta).mockResolvedValue({ puntos: 3, motivo: 'OK' });
});

describe('acceso a la acción legacy de compra', () => {
  it('rechaza sin prestación de lealtad', async () => {
    vi.mocked(getCurrentUser).mockResolvedValue({ ...user, planFeatures: {} } as never);
    expect(await acumularPuntosPorCompraAction(input)).toMatchObject({ success: false, error: { code: 'FEATURE_NOT_AVAILABLE' } });
    expect(acumularPuntosPorCompraVenta).not.toHaveBeenCalled();
  });
  it('rechaza sin permiso de registrar ventas', async () => {
    vi.mocked(getCurrentUser).mockResolvedValue({ ...user, permissions: new Set() } as never);
    expect(await acumularPuntosPorCompraAction(input)).toMatchObject({ success: false, error: { code: 'FORBIDDEN' } });
    expect(acumularPuntosPorCompraVenta).not.toHaveBeenCalled();
  });
  it('solo pasa tenant autenticado y referencia al writer canónico', async () => {
    expect(await acumularPuntosPorCompraAction(input)).toMatchObject({ success: true, data: { puntos: 3, motivo: 'OK' } });
    expect(acumularPuntosPorCompraVenta).toHaveBeenCalledWith({ tenantId: 't1', clienteId: 'c1', ventaId: 'v1', totalCompra: 0 });
  });
});
