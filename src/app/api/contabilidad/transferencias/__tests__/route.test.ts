import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest, NextResponse } from 'next/server';

vi.mock('@/lib/services/audit-log-service', () => ({ AuditLogService: { log: vi.fn().mockResolvedValue(undefined) } }));
vi.mock('@/lib/auth-middleware', () => ({ authenticateUser: vi.fn() }));
vi.mock('@/lib/prisma', () => {
  const client = {
    transferenciaBancaria: {
      findMany: vi.fn(),
      count: vi.fn(),
      findFirst: vi.fn(),
      findUnique: vi.fn().mockResolvedValue(null),
      create: vi.fn(),
    },
    cuentaBancaria: { findFirst: vi.fn(), update: vi.fn() },
    $transaction: vi.fn(),
  };
  return { default: client, prisma: client };
});

import { authenticateUser } from '@/lib/auth-middleware';
import prisma from '@/lib/prisma';
import { GET, POST } from '../route';

vi.mock('@/features/contabilidad/services/accounting-tenant-lock-service', () => ({ acquireAccountingTenantLock: vi.fn() }));
vi.mock('@/features/contabilidad/services/period-close-write-guard', () => ({ guardAccountingWriteInTransaction: vi.fn() }));
vi.mock('@/lib/services/validate-period-write', () => ({ extraerFechaDeBody: vi.fn(), validarEscrituraPeriodo: vi.fn().mockResolvedValue({ permitido: true }) }));
import { guardAccountingWriteInTransaction } from '@/features/contabilidad/services/period-close-write-guard';
import { validarEscrituraPeriodo } from '@/lib/services/validate-period-write';

describe('api/contabilidad/transferencias route', () => {
  beforeEach(() => vi.clearAllMocks());

  it('returns 401 when auth fails', async () => {
    vi.mocked(authenticateUser).mockResolvedValue(
      NextResponse.json({ error: 'Token no proporcionado' }, { status: 401 }) as never,
    );

    const response = await GET(new NextRequest('http://localhost/api/contabilidad/transferencias'));
    expect(response.status).toBe(401);
  });

  it('returns 403 when transferencias bancarias are disabled in the plan', async () => {
    vi.mocked(authenticateUser).mockResolvedValue({
      user: {
        userId: 'u-1',
        role: 'user',
        tenantRole: 'economico',
        planName: 'Básico',
        planFeatures: {
          contabilidad: true,
          'transferencias-bancarias': false,
        },
      },
    } as never);

    const response = await GET(new NextRequest('http://localhost/api/contabilidad/transferencias'));

    expect(response.status).toBe(403);
  });

  it('keeps legacy access for professional tenants while the new flag is being backfilled', async () => {
    vi.mocked(authenticateUser).mockResolvedValue({
      user: {
        userId: 'u-2',
        tenantId: 'tenant-a',
        role: 'user',
        tenantRole: 'economico',
        planName: 'Profesional',
        planFeatures: {
          contabilidad: true,
        },
      },
    } as never);

    vi.mocked(prisma.transferenciaBancaria.findMany).mockResolvedValue([] as never);
    vi.mocked(prisma.transferenciaBancaria.count).mockResolvedValue(0 as never);

    const response = await GET(new NextRequest('http://localhost/api/contabilidad/transferencias'));
    const data = await response.json();

    expect(response.status).toBe(200);
    expect(data.transferencias).toEqual([]);
  });
  it('scopes the listing and both account relations to the authenticated tenant', async () => {
    vi.mocked(authenticateUser).mockResolvedValue({ user: { userId: 'u', role: 'admin', tenantId: 'tenant-a' } } as never);
    vi.mocked(prisma.transferenciaBancaria.findMany).mockResolvedValue([] as never);
    vi.mocked(prisma.transferenciaBancaria.count).mockResolvedValue(0 as never);
    expect((await GET(new NextRequest('http://localhost/api/contabilidad/transferencias'))).status).toBe(200);
    expect(vi.mocked(prisma.transferenciaBancaria.findMany).mock.calls[0][0]?.where).toMatchObject({ tenantId: 'tenant-a', cuentaOrigen: { tenantId: 'tenant-a' }, cuentaDestino: { tenantId: 'tenant-a' } });
  });

  it('rejects a cross-tenant account after acquiring the lock and before any mutation', async () => {
    vi.mocked(authenticateUser).mockResolvedValue({ user: { userId: 'u', role: 'admin', tenantId: 'tenant-a' } } as never);
    vi.mocked(prisma.$transaction).mockImplementation(async (callback: any) => callback(prisma) as never);
    vi.mocked(prisma.cuentaBancaria.findFirst).mockResolvedValueOnce({ cuentaId: 'a', tenantId: 'tenant-a', saldo: 10, moneda: 'CUP', isActive: true } as never).mockResolvedValueOnce(null);
    const response = await POST(new NextRequest('http://localhost/api/contabilidad/transferencias', { method: 'POST', body: JSON.stringify({ cuentaOrigenId: 'a', cuentaDestinoId: 'b', montoOrigen: 1, motivo: 'test', idempotencyKey: 'request-1' }) }));
    expect(response.status).toBe(404);
    expect(guardAccountingWriteInTransaction).toHaveBeenCalled();
    expect(vi.mocked(guardAccountingWriteInTransaction).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(prisma.cuentaBancaria.findFirst).mock.invocationCallOrder[0]);
    expect(prisma.cuentaBancaria.findFirst).toHaveBeenCalledWith({ where: { cuentaId: 'b', tenantId: 'tenant-a' } });
    expect(prisma.cuentaBancaria.update).not.toHaveBeenCalled();
  });

  it('rejects requests without tenant context', async () => {
    vi.mocked(authenticateUser).mockResolvedValue({ user: { userId: 'u', role: 'admin' } } as never);
    expect((await GET(new NextRequest('http://localhost/api/contabilidad/transferencias'))).status).toBe(403);
  });

  it('revalidates balance after locking and refuses insufficient funds without writing', async () => {
    vi.mocked(authenticateUser).mockResolvedValue({ user: { userId: 'u', role: 'admin', tenantId: 'tenant-a' } } as never);
    vi.mocked(prisma.$transaction).mockImplementation(async (callback: any) => callback(prisma) as never);
    vi.mocked(prisma.cuentaBancaria.findFirst).mockResolvedValueOnce({ saldo: 0, moneda: 'CUP', isActive: true } as never).mockResolvedValueOnce({ saldo: 0, moneda: 'CUP', isActive: true } as never);
    const response = await POST(new NextRequest('http://localhost/api/contabilidad/transferencias', { method: 'POST', body: JSON.stringify({ cuentaOrigenId: 'a', cuentaDestinoId: 'b', montoOrigen: 1, motivo: 'test', idempotencyKey: 'request-1' }) }));
    expect(response.status).toBe(400);
    expect(prisma.cuentaBancaria.update).not.toHaveBeenCalled();
    expect(prisma.transferenciaBancaria.create).not.toHaveBeenCalled();
  });

  it('creates a transfer for the authenticated tenant after locking and scoped reads', async () => {
    vi.mocked(authenticateUser).mockResolvedValue({ user: { userId: 'u', role: 'admin', tenantId: 'tenant-a' } } as never);
    vi.mocked(prisma.$transaction).mockImplementation(async (callback: any) => callback(prisma) as never);
    vi.mocked(prisma.cuentaBancaria.findFirst).mockResolvedValueOnce({ saldo: 10, moneda: 'CUP', isActive: true } as never).mockResolvedValueOnce({ saldo: 0, moneda: 'CUP', isActive: true } as never);
    vi.mocked(prisma.transferenciaBancaria.findFirst).mockResolvedValue(null);
    vi.mocked(prisma.transferenciaBancaria.create).mockResolvedValue({ transferenciaId: 't', cuentaOrigen: {}, cuentaDestino: {} } as never);
    vi.mocked(validarEscrituraPeriodo).mockResolvedValueOnce({ permitido: false, modo: 'enforce' } as never);
    const response = await POST(new NextRequest('http://localhost/api/contabilidad/transferencias', { method: 'POST', body: JSON.stringify({ cuentaOrigenId: 'a', cuentaDestinoId: 'b', montoOrigen: 1, motivo: 'test', idempotencyKey: 'request-1', fechaTransferencia: '2001-01-01' }) }));
    expect(response.status).toBe(201);
    expect(validarEscrituraPeriodo).not.toHaveBeenCalled();
    expect(prisma.transferenciaBancaria.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ tenant: { connect: { tenantId: 'tenant-a' } }, cuentaOrigen: { connect: { cuentaId: 'a' } }, cuentaDestino: { connect: { cuentaId: 'b' } }, idempotencyKey: 'request-1' }) }));
    expect(vi.mocked(guardAccountingWriteInTransaction).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(prisma.cuentaBancaria.update).mock.invocationCallOrder[0]);
    const guardArgs = vi.mocked(guardAccountingWriteInTransaction).mock.calls[0][0];
    const createArgs = vi.mocked(prisma.transferenciaBancaria.create).mock.calls[0][0];
    expect(guardArgs.client).toBe(prisma);
    expect(createArgs.data.fechaTransferencia).toEqual(guardArgs.businessDate);
  });

});
