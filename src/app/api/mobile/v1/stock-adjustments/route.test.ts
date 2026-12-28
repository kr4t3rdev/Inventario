import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { POST } from './route';

const mocks = vi.hoisted(() => ({ auth: vi.fn(), apply: vi.fn(), revalidate: vi.fn() }));
vi.mock('@/lib/auth-middleware', () => ({ authenticateUser: mocks.auth }));
vi.mock('@/lib/prisma', () => ({ prisma: {} }));
vi.mock('@/features/inventario/services/ajuste-inventario', () => ({
  aplicarAjuste: mocks.apply, versionStockAjuste: vi.fn(),
}));
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidate }));

const user = {
  userId: 'manager', tenantId: 'empresa', role: 'regularUser', tenantRole: 'manager',
  permissions: new Set(['inventario.ajustes.aplicar']),
};
const key = 'ADB0E48B-CD3E-439B-9EC1-3368A690417A';
const input = {
  productoId: 'producto', ubicacionId: 'almacen', tipoUbicacion: 'almacen',
  cantidadContada: 0, motivo: 'ERROR_CONTEO', versionStock: null,
};

/** @description Construye una solicitud móvil de prueba con una clave opcional. */
function request(body: unknown, operationKey?: string) {
  return new NextRequest('https://example.test/api/mobile/v1/stock-adjustments', {
    method: 'POST', body: JSON.stringify(body),
    headers: operationKey ? { 'Idempotency-Key': operationKey } : {},
  });
}

describe('POST de ajustes móviles', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.auth.mockResolvedValue({ user });
    mocks.apply.mockResolvedValue({ id: 'ajuste' });
  });

  it('rechaza una cuenta sin el permiso de ajuste', async () => {
    mocks.auth.mockResolvedValue({ user: { ...user, permissions: new Set() } });
    expect((await POST(request(input, key))).status).toBe(403);
    expect(mocks.apply).not.toHaveBeenCalled();
  });

  it('requiere clave y versión explícitas aunque la fila de stock no exista', async () => {
    expect((await POST(request(input))).status).toBe(400);
    expect((await POST(request({ ...input, versionStock: undefined }, key))).status).toBe(400);
    expect(mocks.apply).not.toHaveBeenCalled();
  });

  it('acepta un conteo de cero y devuelve solo el recibo del ajuste', async () => {
    const response = await POST(request(input, key));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ id: 'ajuste' });
    expect(mocks.apply).toHaveBeenCalledWith(
      { productoId: 'producto', ubicacionId: 'almacen', tipoUbicacion: 'almacen',
        cantidadContada: 0, motivo: 'ERROR_CONTEO' },
      user, { id: key.toLowerCase(), versionStock: null },
    );
  });
});
