import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fusionarClientesAction } from '@/features/crm/actions';
import { acquireAccountingTenantLock } from '@/features/contabilidad/services/accounting-tenant-lock-service';
import { expectActionFailure } from '@/test/action-response';
import { prisma } from '@/lib/prisma';

const state = vi.hoisted(() => ({
  getCurrentUser: vi.fn(),
  tx: {
    $queryRaw: vi.fn(),
    cliente: { findFirst: vi.fn(), delete: vi.fn() },
    historialPuntos: { findFirst: vi.fn() }, cuponUso: { findFirst: vi.fn() }, auditLog: { findFirst: vi.fn() },
    cuentaPorCobrar: { findFirst: vi.fn(), updateMany: vi.fn() },
    venta: { updateMany: vi.fn() }, factura: { updateMany: vi.fn() },
    contrato: { updateMany: vi.fn() }, oferta: { updateMany: vi.fn() },
    anticipo: { updateMany: vi.fn() }, clienteLealtad: { updateMany: vi.fn() },
    clienteSegmento: { updateMany: vi.fn() }, clienteDuplicado: { create: vi.fn() },
  },
}));
vi.mock('@/lib/prisma', () => ({ prisma: { $transaction: vi.fn((fn) => fn(state.tx)) } }));
vi.mock('@/lib/server-actions/get-current-user', () => ({ getCurrentUser: state.getCurrentUser }));
vi.mock('@/features/contabilidad/services/accounting-tenant-lock-service', () => ({
  acquireAccountingTenantLock: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

const input = { clientePrincipal: 'principal', clienteSecundario: 'secundario' };

beforeEach(() => {
  vi.clearAllMocks();
  state.getCurrentUser.mockResolvedValue({
    userId: 'u1', tenantId: 'tenant-1', name: 'QA', email: 'test@test.invalid',
    role: 'ADMIN', isActive: true, planFeatures: { 'crm-cdp': true },
    permissions: new Set(['operaciones.clientes.gestionar']),
  });
  state.tx.cliente.findFirst.mockImplementation(({ where }) => Promise.resolve(where.OR ? null : { clienteId: where.clienteId }));
  state.tx.$queryRaw.mockResolvedValue([{ clienteId: 'locked' }]);
  state.tx.cuentaPorCobrar.findFirst.mockResolvedValue(null);
  state.tx.historialPuntos.findFirst.mockResolvedValue(null);
  state.tx.cuponUso.findFirst.mockResolvedValue(null);
  state.tx.auditLog.findFirst.mockResolvedValue(null);
});

describe('fusión de clientes con evidencia contable de apertura', () => {
  it('rechaza usuarios sin permiso de gestión antes de abrir la transacción', async () => {
    state.getCurrentUser.mockResolvedValue({
      userId: 'u1', tenantId: 'tenant-1', role: 'user', isActive: true,
      planFeatures: { 'crm-cdp': true }, permissions: new Set<string>(),
    });
    const result = await fusionarClientesAction(input);
    expect(expectActionFailure(result).error?.code).toBe('FORBIDDEN');
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(state.tx.cliente.delete).not.toHaveBeenCalled();
  });

  it.each([
    { clientePrincipal: 'principal', clienteSecundario: 'principal' },
    { clientePrincipal: 'principal', clienteSecundario: ' principal ' },
    { clientePrincipal: 'principal', clienteSecundario: undefined },
    { clientePrincipal: 'principal' },
    { clientePrincipal: '', clienteSecundario: 'secundario' },
    { clientePrincipal: '   ', clienteSecundario: 'secundario' },
    { clientePrincipal: null, clienteSecundario: 'secundario' },
    { clientePrincipal: 'principal', clienteSecundario: 7 },
    undefined,
    null,
  ])('rechaza identidades iguales o inválidas sin abrir transacción (%j)', async (invalidInput) => {
    const result = await fusionarClientesAction(invalidInput as Parameters<typeof fusionarClientesAction>[0]);
    expect({
      success: result.success,
      transacciones: vi.mocked(prisma.$transaction).mock.calls.length,
      eliminaciones: state.tx.cliente.delete.mock.calls,
    }).toEqual({ success: false, transacciones: 0, eliminaciones: [] });
    expect(expectActionFailure(result).error?.code).toBe('VALIDATION_ERROR');
    expect(acquireAccountingTenantLock).not.toHaveBeenCalled();
    expect(state.tx.cliente.findFirst).not.toHaveBeenCalled();
    expect(state.tx.venta.updateMany).not.toHaveBeenCalled();
  });

  it.each(['principal', 'secundario'])(
    'rechaza si el cliente %s tiene CxC inicial y no reasigna relaciones', async (clienteId) => {
      state.tx.cuentaPorCobrar.findFirst.mockResolvedValue({ id: 'cxc-inicial', clienteId });
      const result = await fusionarClientesAction(input);
      expect(result.success).toBe(false);
      expect(expectActionFailure(result).error?.code).toBe('INITIAL_RECEIVABLE_MERGE_BLOCKED');
      expect(state.tx.cuentaPorCobrar.findFirst).toHaveBeenCalledWith({
        where: {
          tenantId: 'tenant-1', clienteId: { in: ['principal', 'secundario'] },
          OR: [{ inicializacionId: { not: null } }, { tipoCuenta: 'APERTURA_EXTERNA' }],
        }, select: { id: true },
      });
      expect(state.tx.venta.updateMany).not.toHaveBeenCalled();
      expect(state.tx.cuentaPorCobrar.updateMany).not.toHaveBeenCalled();
      expect(state.tx.cliente.delete).not.toHaveBeenCalled();
    },
  );

  it.each(['historialPuntos', 'cuponUso'] as const)('rechaza evidencia %s del secundario aunque no tenga perfil', async model => {
    state.tx[model].findFirst.mockResolvedValue({ id: 'evidencia' });
    const result = await fusionarClientesAction(input);
    expect(expectActionFailure(result).error?.code).toBe('CRM_HISTORY_MERGE_BLOCKED');
    expect(state.tx[model].findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: { tenantId: 'tenant-1', clienteId: 'secundario' },
    }));
    expect(state.tx.venta.updateMany).not.toHaveBeenCalled();
    expect(state.tx.cliente.delete).not.toHaveBeenCalled();
  });

  it('rechaza relaciones y acumulados CRM del secundario antes de reasignar', async () => {
    state.tx.cliente.findFirst.mockImplementation(({ where }) => Promise.resolve({ clienteId: where.clienteId }));
    const result = await fusionarClientesAction(input);
    expect(expectActionFailure(result).error?.code).toBe('CRM_HISTORY_MERGE_BLOCKED');
    expect(state.tx.venta.updateMany).not.toHaveBeenCalled();
    expect(state.tx.cliente.delete).not.toHaveBeenCalled();
  });

  it('no emite escrituras para relaciones CRM protegidas durante una fusión válida', async () => {
    const result = await fusionarClientesAction(input);
    expect(result.success).toBe(true);
    expect({
      ventas: state.tx.venta.updateMany.mock.calls.length,
      lealtad: state.tx.clienteLealtad.updateMany.mock.calls.length,
      segmentos: state.tx.clienteSegmento.updateMany.mock.calls.length,
    }).toEqual({ ventas: 0, lealtad: 0, segmentos: 0 });
    for (const model of ['factura', 'cuentaPorCobrar', 'contrato', 'oferta', 'anticipo'] as const) {
      expect(state.tx[model].updateMany).toHaveBeenCalledExactlyOnceWith({
        where: { clienteId: 'secundario', tenantId: 'tenant-1' },
        data: { clienteId: 'principal' },
      });
    }
    expect(state.tx.clienteDuplicado.create).toHaveBeenCalledOnce();
    expect(state.tx.cliente.delete).toHaveBeenCalledExactlyOnceWith({
      where: { clienteId: 'secundario', tenantId: 'tenant-1' },
    });
  });

  it('serializa con la inicialización y permite la fusión cuando no hay CxC inicial', async () => {
    const result = await fusionarClientesAction(input);
    expect(result.success).toBe(true);
    expect(acquireAccountingTenantLock).toHaveBeenCalledWith(state.tx, 'tenant-1');
    expect(vi.mocked(acquireAccountingTenantLock).mock.invocationCallOrder[0])
      .toBeLessThan(state.tx.cuentaPorCobrar.findFirst.mock.invocationCallOrder[0]);
    expect(state.tx.cuentaPorCobrar.updateMany).toHaveBeenCalledWith({
      where: { clienteId: 'secundario', tenantId: 'tenant-1' },
      data: { clienteId: 'principal' },
    });
  });
});
