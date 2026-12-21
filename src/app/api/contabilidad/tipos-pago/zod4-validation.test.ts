import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => ({
  findFirst: vi.fn(),
  create: vi.fn(),
  updateMany: vi.fn(),
}));

vi.mock('@/lib/prisma', () => {
  const prisma = { tipoPago: mocks, cuentaBancaria: { findFirst: vi.fn() } };
  return { prisma, default: prisma };
});
vi.mock('@/lib/auth-middleware', () => ({
  authenticateUser: vi.fn().mockResolvedValue({ user: { userId: 'u1', tenantId: 't1' } }),
}));
vi.mock('@/lib/services/tenant-scope', () => ({
  requireTenant: vi.fn(() => 't1'),
  requirePermission: vi.fn(),
}));
vi.mock('@/lib/services/validate-period-write', () => ({
  extraerFechaDeBody: vi.fn(),
  validarEscrituraPeriodo: vi.fn(),
}));
vi.mock('@/lib/services/audit-log-service', () => ({ AuditLogService: { log: vi.fn() } }));

describe('validación de tipos de pago', () => {
  beforeEach(() => vi.clearAllMocks());

  it.each([
    ['crear', () => import('./route'), 'POST', { nombre: '' }],
    ['editar', () => import('./[id]/route'), 'PUT', { nombre: '' }],
    ['validar', () => import('./validar/route'), 'POST', { nombre: '', requiereCuenta: false }],
  ] as const)('%s devuelve detalles sin escribir datos inválidos', async (_name, load, method, body) => {
    const routes = await load();
    const handler = routes[method as keyof typeof routes] as (
      request: NextRequest,
      context: { params: Promise<{ id: string }> },
    ) => Promise<Response>;
    const response = await handler(new NextRequest('http://localhost/api/contabilidad/tipos-pago', {
      method,
      body: JSON.stringify(body),
    }), { params: Promise.resolve({ id: 'tipo-1' }) });
    const result = await response.json();

    expect(response.status).toBe(400);
    expect(result.code).toBe('VALIDATION_ERROR');
    expect(result.details).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: ['nombre'] }),
    ]));
    expect(mocks.findFirst).not.toHaveBeenCalled();
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.updateMany).not.toHaveBeenCalled();
  });
});
