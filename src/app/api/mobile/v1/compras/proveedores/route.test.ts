import { NextRequest } from 'next/server';
import { expect, it, vi } from 'vitest';
import { getMobilePermissionKey } from '@/lib/auth/route-permissions';
import { GET } from './route';

const mocks = vi.hoisted(() => ({ auth: vi.fn(), findMany: vi.fn() }));
vi.mock('@/lib/auth-middleware', () => ({ authenticateUser: mocks.auth }));
vi.mock('@/lib/prisma', () => ({ prisma: { vendor: { findMany: mocks.findMany } } }));

const path = '/api/mobile/v1/compras/proveedores';
const request = new NextRequest(`https://example.test${path}`);

it('exige permiso de compras y empresa antes de consultar el directorio', async () => {
  expect(getMobilePermissionKey(path, 'GET')).toBe('compras.compras.gestionar');
  mocks.auth.mockResolvedValueOnce(new Response(null, { status: 403 }));
  expect((await GET(request)).status).toBe(403);
  mocks.auth.mockResolvedValueOnce({ user: {} });
  expect((await GET(request)).status).toBe(403);
  expect(mocks.findMany).not.toHaveBeenCalled();
});

it('limita el directorio a la empresa y selecciona solo identificación, nombre y código', async () => {
  mocks.auth.mockResolvedValueOnce({ user: { tenantId: 'empresa-a' } });
  const item = { vendorId: 'v1', nombre: 'Proveedor de prueba', vendorCode: 'AB' };
  mocks.findMany.mockResolvedValueOnce([item]);
  const response = await GET(request);
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ items: [item] });
  expect(mocks.findMany).toHaveBeenCalledWith({
    where: { tenantId: 'empresa-a' },
    select: { vendorId: true, nombre: true, vendorCode: true },
    orderBy: [{ nombre: 'asc' }, { vendorId: 'asc' }],
  });
});
