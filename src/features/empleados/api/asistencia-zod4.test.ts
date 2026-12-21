import { describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import type { AuthenticatedUser } from '@/lib/auth-middleware';

vi.mock('@/lib/prisma', () => ({ prisma: {} }));
vi.mock('@/lib/services/tenant-scope', () => ({
  requireFeature: vi.fn(),
  requirePermission: vi.fn(),
  requireTenant: vi.fn(() => 'tenant-1'),
}));

import { postAsistenciaHandler, updateAsistenciaHandler } from './asistencia';

const user = {} as AuthenticatedUser;

describe('errores de validación de asistencia con Zod 4', () => {
  it.each([undefined, 'otro'])('devuelve el mensaje para acción %s', async (action) => {
    const request = new NextRequest('http://localhost/api/asistencia', {
      method: 'POST',
      body: JSON.stringify({ employeeId: 'empleado-1', action }),
    });
    const response = await postAsistenciaHandler(request, {}, user);

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      error: 'Datos inválidos',
      details: [{ path: ['action'], message: "Acción debe ser 'checkin' o 'checkout'" }],
    });
  });

  it('incluye detalles de validación al actualizar', async () => {
    const request = new NextRequest('http://localhost/api/asistencia/1', {
      method: 'PUT',
      body: JSON.stringify({ totalHours: -1 }),
    });
    const response = await updateAsistenciaHandler(
      request,
      { params: Promise.resolve({ id: '1' }) },
      user,
    );

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      error: 'Datos inválidos',
      details: [{ path: ['totalHours'] }],
    });
  });
});
