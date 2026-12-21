import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const { upsert } = vi.hoisted(() => ({ upsert: vi.fn() }));

vi.mock('@/lib/prisma', () => ({
  default: { configuracionContratos: { upsert } },
}));
vi.mock('@/lib/auth-middleware', () => ({
  authenticateUser: vi.fn().mockResolvedValue({ user: { tenantId: 'tenant-test' } }),
  withAuth: (handler: unknown) => handler,
}));

import { PUT } from './route';

describe('configuración de contratos', () => {
  beforeEach(() => {
    upsert.mockReset();
  });

  it('devuelve los detalles de validación sin actualizar datos inválidos', async () => {
    const request = new NextRequest('http://localhost/api/configuracion/sistema/contratos', {
      method: 'PUT',
      body: JSON.stringify({ diasAvisoVencimiento: 0 }),
      headers: { 'Content-Type': 'application/json' },
    });

    const response = await PUT(request, {});
    const body = await response.json();

    expect(response.status).toBe(400);
    expect(body.details).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: ['diasAvisoVencimiento'] }),
    ]));
    expect(upsert).not.toHaveBeenCalled();
  });
});
