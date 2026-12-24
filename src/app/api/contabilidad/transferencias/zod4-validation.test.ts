import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => ({ transaction: vi.fn(), findUnique: vi.fn() }));
vi.mock('@/lib/prisma', () => {
  const client = { $transaction: mocks.transaction, cuentaBancaria: { findUnique: mocks.findUnique } };
  return { default: client, prisma: client };
});
vi.mock('@/lib/auth-middleware', () => ({
  authenticateUser: vi.fn().mockResolvedValue({
    user: { userId: 'u1', tenantId: 't1', role: 'admin' },
  }),
}));

describe('validación de transferencias con Zod 4', () => {
  beforeEach(() => vi.clearAllMocks());

  it.each([
    ['ejecutar', () => import('./route'), 'montoOrigen'],
    ['validar', () => import('./validar/route'), 'monto'],
  ] as const)('%s rechaza el monto inválido sin operar', async (_name, load, field) => {
    const { POST } = await load();
    const request = new NextRequest('http://localhost/api/contabilidad/transferencias', {
      method: 'POST',
      body: JSON.stringify({
        cuentaOrigenId: 'origen',
        cuentaDestinoId: 'destino',
        motivo: 'prueba',
        [field]: -1,
      }),
    });
    const response = await POST(request);
    const body = await response.json();

    expect(response.status).toBe(400);
    expect(body.details).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: [field] }),
    ]));
    expect(mocks.transaction).not.toHaveBeenCalled();
    expect(mocks.findUnique).not.toHaveBeenCalled();
  });
  it('rechaza ejecución sin clave estable antes de cualquier escritura', async () => {
    const { POST } = await import('./route');
    const response = await POST(new NextRequest('http://localhost/api/contabilidad/transferencias', {
      method: 'POST', body: JSON.stringify({ cuentaOrigenId: 'a', cuentaDestinoId: 'b', montoOrigen: 1, motivo: 'prueba' }),
    }));
    expect(response.status).toBe(400);
    expect((await response.json()).details).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: ['idempotencyKey'] }),
    ]));
    expect(mocks.transaction).not.toHaveBeenCalled();
  });
});
