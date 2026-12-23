import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/server-actions/get-current-user');
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
const { db } = vi.hoisted(() => ({
  db: {
    venta: { findFirst: vi.fn() },
    cupon: { findFirst: vi.fn(), update: vi.fn() },
    cuponUso: { findFirst: vi.fn(), create: vi.fn(), count: vi.fn() },
    cliente: { findFirst: vi.fn() },
  },
}));
vi.mock('@/lib/prisma', () => ({ prisma: { ...db, $transaction: vi.fn((work) => work(db)) } }));

import { getCurrentUser } from '@/lib/server-actions/get-current-user';
import { aplicarCuponAction } from '../actions';

const input = { codigo: 'VIP', ventaId: 'venta-1', canal: 'POS' as const, totalCompra: 999999 };
beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getCurrentUser).mockResolvedValue({
    userId: 'u-1', tenantId: 'tenant-1', role: 'admin', isActive: true,
  } as never);
  db.cupon.findFirst.mockResolvedValue({
    cuponId: 'cup-1', codigo: 'VIP', tipo: 'PORCENTAJE', valor: 10, activo: true,
    validoDesde: new Date('2020-01-01'), validoHasta: null,
  });
  db.venta.findFirst.mockResolvedValue(null);
  db.cuponUso.findFirst.mockResolvedValue(null);
});

describe('canje legado no permite fabricar consumos', () => {
  it('rechaza una venta inexistente o ajena sin escribir usos', async () => {
    const result = await aplicarCuponAction(input);
    expect(result).toMatchObject({ success: true, data: { valido: false } });
    expect(db.venta.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ tenantId: 'tenant-1', ventaId: 'venta-1' }),
    }));
    expect(db.cuponUso.create).not.toHaveBeenCalled();
    expect(db.cupon.update).not.toHaveBeenCalled();
  });

  it('solo confirma uso ya persistido y devuelve el importe real, no el payload', async () => {
    vi.mocked(getCurrentUser).mockResolvedValueOnce({
      userId: 'u-1', tenantId: 'tenant-1', role: 'regularUser', isActive: true,
      planFeatures: { 'cupones-promociones': true }, permissions: new Set(['ventas.venta.registrar']),
    } as never);
    db.venta.findFirst.mockResolvedValue({ clienteId: 'c1' });
    db.cuponUso.findFirst.mockResolvedValue({ descuentoAplicado: 100, cupon: { cuponId: 'cup-1', codigo: 'VIP' } });
    expect(await aplicarCuponAction({ ...input, clienteId: 'inventado' })).toMatchObject({
      success: true, data: { valido: true, descuento: 100, cuponId: 'cup-1' },
    });
    expect(db.cuponUso.create).not.toHaveBeenCalled();
    expect(db.cupon.update).not.toHaveBeenCalled();
  });
});
