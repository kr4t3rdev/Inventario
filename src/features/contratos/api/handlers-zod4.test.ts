import { describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

vi.mock('@/lib/prisma', () => ({
  prisma: { contrato: { findFirst: vi.fn().mockResolvedValue({ contratoId: '1' }) } },
}));
vi.mock('@/lib/auth-middleware', () => ({
  authenticateUser: vi.fn().mockResolvedValue({ user: { tenantId: 'tenant-1' } }),
}));
vi.mock('@/lib/services/tenant-scope', () => ({ requireTenant: vi.fn(() => 'tenant-1') }));
vi.mock('../access', () => ({
  requireContratosFeature: vi.fn(),
  contratosAccessErrorResponse: vi.fn(() => null),
}));

import {
  bulkDeleteContratosHandler,
  bulkUpdateContratoStatusHandler,
  createContratoFirmaHandler,
  createContratoHandler,
  updateContratoHandler,
} from './handlers';

const context = { params: Promise.resolve({ id: '1' }) };

function request(body: unknown): NextRequest {
  return new NextRequest('http://localhost/api/contratos', {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

describe('validación de contratos con Zod 4', () => {
  it.each([
    ['crear', createContratoHandler, {}, 'tipo'],
    ['estado masivo', bulkUpdateContratoStatusHandler, { ids: [], estado: 'otro' }, 'estado'],
    ['eliminar masivo', bulkDeleteContratosHandler, { ids: 'incorrecto' }, 'ids'],
  ])('%s incluye detalles en el error 400', async (_nombre, handler, body, field) => {
    const response = await handler(request(body));
    expect(response.status).toBe(400);
    expect((await response.json()).details).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: [field] }),
    ]));
  });

  it('incluye detalles al crear una firma inválida', async () => {
    const response = await createContratoFirmaHandler(request({}), context);
    expect(response.status).toBe(400);
    expect((await response.json()).details).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: ['firmanteId'] }),
    ]));
  });

  it.each([
    ['SUMINISTROS', 'vendorId', 'El campo Proveedor es requerido para contratos de tipo SUMINISTROS'],
    ['COMPRA_VENTA', 'clienteId', 'El campo Cliente es requerido para contratos de tipo COMPRA_VENTA o SERVICIO'],
    ['SERVICIO', 'clienteId', 'El campo Cliente es requerido para contratos de tipo COMPRA_VENTA o SERVICIO'],
  ])('conserva el mensaje y campo para %s', async (tipo, field, message) => {
    const response = await updateContratoHandler(request({ tipo, [field]: null }), context);
    expect(response.status).toBe(400);
    expect((await response.json()).details).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: [field], message }),
    ]));
  });
});
