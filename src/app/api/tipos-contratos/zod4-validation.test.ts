import { describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => ({ findFirst: vi.fn(), create: vi.fn() }));
vi.mock('@/lib/prisma', () => ({ default: { tipoContratoCustom: mocks } }));
vi.mock('@/lib/auth-middleware', () => ({
  authenticateUser: vi.fn().mockResolvedValue({ user: { userId: 'u1', tenantId: 't1' } }),
  withAuth: (handler: unknown) => handler,
}));
vi.mock('@/lib/services/tenant-scope', () => ({
  requireTenant: vi.fn(() => 't1'),
  requirePermission: vi.fn(),
}));
vi.mock('@/features/contratos/access', () => ({
  requireContratosFeature: vi.fn(),
  contratosAccessErrorResponse: vi.fn(() => null),
}));

import { POST } from './route';

describe('tipos de contrato con Zod 4', () => {
  it('responde 400 con el campo inválido y no crea registros', async () => {
    const response = await POST(new NextRequest('http://localhost/api/tipos-contratos', {
      method: 'POST',
      body: JSON.stringify({ nombre: 'a' }),
    }), {});
    const body = await response.json();

    expect(response.status).toBe(400);
    expect(body.details).toEqual(expect.arrayContaining([
      { field: 'nombre', message: 'El nombre debe tener al menos 3 caracteres' },
    ]));
    expect(mocks.findFirst).not.toHaveBeenCalled();
    expect(mocks.create).not.toHaveBeenCalled();
  });
});
