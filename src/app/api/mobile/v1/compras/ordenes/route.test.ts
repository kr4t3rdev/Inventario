import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { getMobilePermissionKey } from '@/lib/auth/route-permissions';
import { POST } from './route';

const mocks = vi.hoisted(() => ({ authenticate: vi.fn(), create: vi.fn() }));
vi.mock('@/lib/auth-middleware', () => ({ authenticateUser: mocks.authenticate }));
vi.mock('@/features/compras-productos/crear-orden-compra', () => ({
  crearOrdenCompra: mocks.create,
}));

const key = randomUUID();
const body = { proveedorId: 'v1', items: [{ productoId: 'p1', cantidadPedida: 2, precioUnitario: 100 }] };
const request = (payload: unknown, idempotencyKey = key) =>
  new Request('https://example.test/api/mobile/v1/compras/ordenes', {
    method: 'POST', headers: { 'Idempotency-Key': idempotencyKey }, body: JSON.stringify(payload),
  });
const user = {
  tenantId: 'tenant-qa', userId: 'user-qa', role: 'regularUser',
  permissions: new Set(['compras.compras.gestionar']),
};

it('no crea órdenes sin permiso, con clave inválida o con precio omitido', async () => {
  expect(getMobilePermissionKey('/api/mobile/v1/compras/ordenes', 'POST'))
    .toBe('compras.compras.gestionar');
  mocks.authenticate.mockResolvedValueOnce({ user: { ...user, permissions: new Set() } });
  expect((await POST(request(body))).status).toBe(403);
  mocks.authenticate.mockResolvedValue({ user });
  expect((await POST(request(body, 'bad-key'))).status).toBe(422);
  expect((await POST(request({ proveedorId: 'v1', items: [{ productoId: 'p1', cantidadPedida: 2 }] })))
    .status).toBe(422);
  expect(mocks.create).not.toHaveBeenCalled();
});

it('responde con el identificador, estado y total de la orden creada', async () => {
  mocks.authenticate.mockResolvedValueOnce({ user });
  mocks.create.mockResolvedValueOnce({ id: 'oc1', estado: 'BORRADOR', total: 200, proveedorId: 'v1' });
  const response = await POST(request(body));
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ id: 'oc1', estado: 'BORRADOR', total: 200 });
  expect(mocks.create).toHaveBeenCalledWith(body, user, key);
});
