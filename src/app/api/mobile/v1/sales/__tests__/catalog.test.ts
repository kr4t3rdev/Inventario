import { NextRequest } from 'next/server';
import { expect, it, vi } from 'vitest';
import { getMobilePermissionKey } from '@/lib/auth/route-permissions';
import { GET } from '../catalog/route';

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  clients: vi.fn(),
  points: vi.fn(),
  prices: vi.fn(),
  stock: vi.fn(),
  receipts: vi.fn(),
  adjustments: vi.fn(),
  shifts: vi.fn(),
  defaultList: vi.fn(),
}));
vi.mock('@/lib/auth-middleware', () => ({ authenticateUser: mocks.auth }));
vi.mock('@/lib/prisma', () => ({
  prisma: {
    cliente: { findMany: mocks.clients },
    puntoDeVenta: { findMany: mocks.points },
    listaPrecio: { findFirst: mocks.defaultList },
    precioProducto: { findMany: mocks.prices },
    stockUbicacion: { findMany: mocks.stock },
    ventaMovilRecibo: { findMany: mocks.receipts },
    ajusteInventario: { findMany: mocks.adjustments },
    turnoPuntoVenta: { findMany: mocks.shifts },
    $transaction(run: (tx: unknown) => Promise<unknown>) { return run(this); },
  },
}));

const path = '/api/mobile/v1/sales/catalog';
const request = new NextRequest(`https://example.test${path}`);

it('exige permiso de registro y empresa activa antes de consultar', async () => {
  expect(getMobilePermissionKey(path, 'GET')).toBe('ventas.venta.registrar');
  mocks.auth.mockResolvedValueOnce(new Response(null, { status: 401 }));
  expect((await GET(request)).status).toBe(401);
  mocks.auth.mockResolvedValueOnce({ user: {} });
  expect((await GET(request)).status).toBe(403);
  expect(mocks.clients).not.toHaveBeenCalled();
});

it('limita los precios a productos y listas aplicables de la empresa', async () => {
  mocks.auth.mockResolvedValue({
    user: { tenantId: 't', userId: 'u', planFeatures: { 'turnos-pos': true } },
  });
  mocks.shifts.mockResolvedValue([{ id: 'turno1', puntoDeVentaId: 'p' }]);
  mocks.stock.mockResolvedValue([
    { ubicacionId: 'p', productoId: 'oil', cantidadDisponible: 46 },
  ]);
  mocks.receipts.mockResolvedValue([{ clave: 'a2df6121-6957-4149-a84e-f57a79efdd69' }]);
  mocks.adjustments.mockResolvedValue([{ operacionMovilId: '3f33afb8-003a-46e4-986a-a503916ef272' }]);
  mocks.clients.mockResolvedValue([{ clienteId: 'c', nombre: 'Ana', listaPrecioId: 'vip' }]);
  mocks.points.mockResolvedValue([{ pvId: 'p', nombre: 'Centro', listaPrecioId: null }]);
  mocks.defaultList.mockResolvedValue({ id: 'normal' });
  mocks.prices.mockResolvedValue([
    { productoId: 'oil', listaPrecioId: 'vip', precio: 150 },
    { productoId: 'oil', listaPrecioId: 'normal', precio: 165 },
  ]);
  const response = await GET(request);
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    customers: [{ id: 'c', name: 'Ana', listId: 'vip' }],
    points: [{ id: 'p', name: 'Centro', listId: null }],
    defaultListId: 'normal',
    openShifts: { p: 'turno1' },
    prices: { oil: { vip: 150, normal: 165 } },
    inventory: {
      byPoint: { p: { oil: 46 } },
      applied: ['a2df6121-6957-4149-a84e-f57a79efdd69'],
      appliedAdjustments: ['3f33afb8-003a-46e4-986a-a503916ef272'],
    },
  });
  expect(mocks.stock.mock.calls[0][0].where).toMatchObject({
    tenantId: 't', tipoUbicacion: 'punto_venta', ubicacionId: { in: ['p'] },
    producto: { tenantId: 't' },
  });
  expect(mocks.receipts.mock.calls[0][0]).toEqual({
    where: { tenantId: 't', userId: 'u' }, select: { clave: true },
  });
  expect(mocks.shifts.mock.calls[0][0].where).toEqual({
    tenantId: 't', estado: 'ABIERTO', puntoDeVentaId: { in: ['p'] },
  });
  mocks.shifts.mockResolvedValueOnce([
    { id: 'a', puntoDeVentaId: 'p' }, { id: 'b', puntoDeVentaId: 'p' },
  ]);
  expect(await (await GET(request)).json()).toMatchObject({ openShifts: {} });
  for (const method of [mocks.clients, mocks.points, mocks.defaultList]) {
    expect(method).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ tenantId: 't' }),
    }));
  }
  expect(mocks.prices.mock.calls[0][0].where).toMatchObject({
    producto: { tenantId: 't' }, listaPrecio: { tenantId: 't' },
    listaPrecioId: { in: expect.arrayContaining(['vip', 'normal']) },
  });
});
