/**
 * @description Tests para integrarArqueosEnPeriodoAction.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { AuthenticatedUser } from '@/lib/auth-middleware';

const mockPrisma = vi.hoisted(() => ({
  $transaction: vi.fn(),
  $executeRaw: vi.fn(),
  periodoContable: {
    findFirst: vi.fn(),
  },
  arqueoCaja: {
    findMany: vi.fn(),
    updateMany: vi.fn(),
  },
  venta: {
    findMany: vi.fn(),
  },
  aperturaPeriodo: {
    update: vi.fn(),
  },
}));

const mockUser = vi.hoisted((): AuthenticatedUser => ({
  userId: 'user-1',
  tenantId: 'tenant-mock-1',
  role: 'admin',
  isActive: true,
  email: 'test@test.com',
  name: 'Test User',
}));

vi.mock('@/lib/prisma', () => ({
  prisma: mockPrisma,
}));

vi.mock('@/lib/services/tenant-scope', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/services/tenant-scope')>()),
  requireTenant: vi.fn(() => 'tenant-mock-1'),
  requireFeature: vi.fn(),
}));

vi.mock('@/lib/server-actions/get-current-user', () => ({
  getCurrentUser: vi.fn(() => Promise.resolve(mockUser)),
}));

import { getCurrentUser } from '@/lib/server-actions/get-current-user';
import { integrarArqueosEnPeriodoAction } from '../actions-periodos';

function mockPeriodo(periodo: unknown, ancestor: unknown = null) {
  mockPrisma.periodoContable.findFirst.mockImplementation(async ({ where }) =>
    where.tipo?.in ? ancestor : periodo);
}

describe('integrarArqueosEnPeriodoAction', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getCurrentUser).mockResolvedValue(mockUser);
    mockPrisma.$transaction.mockImplementation(async (operation) => operation(mockPrisma));
    mockPrisma.arqueoCaja.updateMany.mockResolvedValue({ count: 1 });
    mockPrisma.$executeRaw.mockResolvedValue(1);
  });

  it('should integrate arqueos and update detalleJson', async () => {
    mockPeriodo({
      periodoId: 'periodo-1',
      tenantId: 'tenant-mock-1',
      tipo: 'MENSUAL',
      estado: 'ABIERTO',
      fechaInicio: new Date('2026-01-01'),
      fechaFin: new Date('2026-01-31'),
      apertura: { aperturaId: 'ap-1', tenantId: 'tenant-mock-1', detalleJson: null },
    });

    mockPrisma.arqueoCaja.findMany.mockResolvedValue([
      {
        id: 'arqueo-1',
        puntoDeVentaId: 'pv-1',
        totalEfectivoCup: 150000,
        totalEfectivoUsd: 0,
        totalTarjeta: 50000,
        totalTransferencia: 0,
        totalCredito: 0,
        diferenciaCup: 0,
        diferenciaUsd: 0,
        contabilizado: false,
      },
    ]);

    mockPrisma.venta.findMany.mockResolvedValue([
      { metodoPago: 'EFECTIVO', total: 100000 },
      { metodoPago: 'TARJETA', total: 50000 },
    ]);

    const result = await integrarArqueosEnPeriodoAction('periodo-1');

    expect(result.success).toBe(true);
    if (result.success && result.data) {
      expect(result.data.arqueosIntegrados).toBe(1);
    }

    // Verificar que se actualizó detalleJson
    expect(mockPrisma.aperturaPeriodo.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { periodoId: 'periodo-1', tenantId: 'tenant-mock-1' },
        data: expect.objectContaining({
          detalleJson: expect.objectContaining({
            ventasPorMetodoPago: expect.objectContaining({
              efectivo: 100000,
              tarjeta: 50000,
            }),
          }),
        }),
      }),
    );

    // Verificar que se marcaron como contabilizados
    expect(mockPrisma.arqueoCaja.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: { in: ['arqueo-1'] } }),
        data: { contabilizado: true },
      }),
    );
  });

  it('must not manufacture a zero-balance opening when integrating without one', async () => {
    mockPeriodo({
      periodoId: 'periodo-1',
      tenantId: 'tenant-mock-1',
      tipo: 'MENSUAL',
      estado: 'ABIERTO',
      fechaInicio: new Date('2026-01-01'),
      fechaFin: new Date('2026-01-31'),
      apertura: null,
    });
    mockPrisma.arqueoCaja.findMany.mockResolvedValue([{ id: 'arqueo-1' }]);

    const result = await integrarArqueosEnPeriodoAction('periodo-1');

    expect(result.success).toBe(false);
    expect(mockPrisma.aperturaPeriodo.update).not.toHaveBeenCalled();
    expect(mockPrisma.arqueoCaja.updateMany).not.toHaveBeenCalled();
  });

  it('should return 0 when no arqueos to integrate', async () => {
    mockPeriodo({
      periodoId: 'periodo-1',
      tenantId: 'tenant-mock-1',
      tipo: 'MENSUAL',
      estado: 'ABIERTO',
      fechaInicio: new Date('2026-01-01'),
      fechaFin: new Date('2026-01-31'),
      apertura: null,
    });

    mockPrisma.arqueoCaja.findMany.mockResolvedValue([]);

    const result = await integrarArqueosEnPeriodoAction('periodo-1');

    expect(result.success).toBe(true);
    if (result.success && result.data) {
      expect(result.data.arqueosIntegrados).toBe(0);
    }

    // No debe llamar upsert ni updateMany si no hay arqueos
    expect(mockPrisma.aperturaPeriodo.update).not.toHaveBeenCalled();
    expect(mockPrisma.arqueoCaja.updateMany).not.toHaveBeenCalled();
  });

  it('should not re-integrate already contabilizado arqueos', async () => {
    mockPeriodo({
      periodoId: 'periodo-1',
      tenantId: 'tenant-mock-1',
      tipo: 'MENSUAL',
      estado: 'ABIERTO',
      fechaInicio: new Date('2026-01-01'),
      fechaFin: new Date('2026-01-31'),
      apertura: { aperturaId: 'ap-1', tenantId: 'tenant-mock-1', detalleJson: null },
    });

    // Primera integración: 1 arqueo
    mockPrisma.arqueoCaja.findMany
      .mockResolvedValueOnce([{ id: 'arqueo-1', /* ... */ }])
      .mockResolvedValueOnce([]); // Segunda llamada: 0 arqueos no contabilizados
    mockPrisma.venta.findMany.mockResolvedValue([]);

    const firstResult = await integrarArqueosEnPeriodoAction('periodo-1');
    expect(firstResult.success).toBe(true);

    const secondResult = await integrarArqueosEnPeriodoAction('periodo-1');
    expect(secondResult.success).toBe(true);
    if (secondResult.success && secondResult.data) {
      expect(secondResult.data.arqueosIntegrados).toBe(0);
    }
  });

  it('should fail when periodo does not exist', async () => {
    mockPeriodo(null);

    const result = await integrarArqueosEnPeriodoAction('periodo-invalid');

    expect(result.success).toBe(false);
    if (!result.success && result.error) {
      expect(result.error.message).toContain('no encontrado');
    }
  });
  const fixturePeriodo = (detalleJson: unknown = null, estado = 'ABIERTO') => ({
    periodoId: 'periodo-1', tenantId: 'tenant-mock-1', tipo: 'MENSUAL', estado,
    fechaInicio: new Date('2026-01-01'), fechaFin: new Date('2026-01-31'),
    apertura: { aperturaId: 'ap-1', tenantId: 'tenant-mock-1', detalleJson },
  });
  const nuevoArqueo = { id: 'arqueo-2', puntoDeVentaId: 'pv-2', totalEfectivoCup: 500,
    totalEfectivoUsd: 0, totalTarjeta: 0, totalTransferencia: 0, totalCredito: 0,
    diferenciaCup: 0, diferenciaUsd: 0 };

  it('#63 conserva la evidencia previa de apertura y todos los lotes de arqueo', async () => {
    const anterior = { arqueoId: 'arqueo-1', totalEfectivoCup: 400, evidencia: 'original' };
    mockPeriodo(fixturePeriodo({
      origen: 'APERTURA', evidencia: { hash: 'conservar' }, arqueos: [anterior],
    }));
    mockPrisma.arqueoCaja.findMany.mockResolvedValue([nuevoArqueo]);
    mockPrisma.venta.findMany.mockResolvedValue([]);
    expect((await integrarArqueosEnPeriodoAction('periodo-1')).success).toBe(true);
    expect(mockPrisma.aperturaPeriodo.update).toHaveBeenCalledWith(expect.objectContaining({
      data: { detalleJson: expect.objectContaining({
        origen: 'APERTURA', evidencia: { hash: 'conservar' },
        arqueos: [anterior, expect.objectContaining({ arqueoId: 'arqueo-2' })],
      }) },
    }));
  });

  it('#64 serializa el lote completo bajo transacción y no integra arqueos abiertos', async () => {
    mockPeriodo(fixturePeriodo());
    mockPrisma.arqueoCaja.findMany.mockResolvedValue([nuevoArqueo]);
    mockPrisma.venta.findMany.mockResolvedValue([]);
    expect((await integrarArqueosEnPeriodoAction('periodo-1')).success).toBe(true);
    expect(mockPrisma.$transaction).toHaveBeenCalledOnce();
    expect(mockPrisma.$executeRaw).toHaveBeenCalled();
    expect(mockPrisma.arqueoCaja.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ tenantId: 'tenant-mock-1', turno: { tenantId: 'tenant-mock-1', estado: 'CERRADO' } }),
    }));
    expect(mockPrisma.arqueoCaja.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ tenantId: 'tenant-mock-1', contabilizado: false }),
    }));
  });

  it('#64 no modifica un periodo cerrado', async () => {
    mockPeriodo(fixturePeriodo(null, 'CERRADO'));
    mockPrisma.arqueoCaja.findMany.mockResolvedValue([nuevoArqueo]);
    mockPrisma.venta.findMany.mockResolvedValue([]);
    expect((await integrarArqueosEnPeriodoAction('periodo-1')).success).toBe(false);
    expect(mockPrisma.aperturaPeriodo.update).not.toHaveBeenCalled();
    expect(mockPrisma.arqueoCaja.updateMany).not.toHaveBeenCalled();
  });

  it('rechaza evidencia auxiliar en subperíodo reabierto si el padre está aprobado', async () => {
    mockPeriodo(fixturePeriodo(null, 'REABIERTO'), { ...fixturePeriodo(null, 'APROBADO'),
      periodoId: 'parent', tipo: 'ANUAL' });
    expect((await integrarArqueosEnPeriodoAction('periodo-1')).success).toBe(false);
    expect(mockPrisma.arqueoCaja.findMany).not.toHaveBeenCalled();
    expect(mockPrisma.aperturaPeriodo.update).not.toHaveBeenCalled();
    expect(mockPrisma.arqueoCaja.updateMany).not.toHaveBeenCalled();
  });

  it('requiere permiso contable además de la funcionalidad del plan', async () => {
    vi.mocked(getCurrentUser).mockResolvedValue({ ...mockUser, role: 'regularUser', tenantRole: 'dependiente',
      permissions: new Set(), planFeatures: { contabilidad: true } });
    expect(await integrarArqueosEnPeriodoAction('periodo-1')).toMatchObject({ success: false, error: { code: 'FORBIDDEN' } });
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
  });

  it('#64 no confirma si el claim no actualiza todos los arqueos', async () => {
    mockPeriodo(fixturePeriodo());
    mockPrisma.arqueoCaja.findMany.mockResolvedValue([nuevoArqueo]);
    mockPrisma.venta.findMany.mockResolvedValue([]);
    mockPrisma.arqueoCaja.updateMany.mockResolvedValue({ count: 0 });
    expect((await integrarArqueosEnPeriodoAction('periodo-1')).success).toBe(false);
  });

  it('#65 no incluye las ventas anuladas, borradas ni pedidos en el agregado', async () => {
    mockPeriodo(fixturePeriodo());
    mockPrisma.arqueoCaja.findMany.mockResolvedValue([nuevoArqueo]);
    mockPrisma.venta.findMany.mockImplementation(async ({ where }) => {
      const valid = { metodoPago: 'EFECTIVO', total: 500 };
      const cancelled = { metodoPago: 'EFECTIVO', total: 700 };
      return where.deletedAt === null && where.estado?.notIn?.includes('ANULADA') &&
        where.estado?.notIn?.includes('PEDIDO') ? [valid] : [valid, cancelled];
    });
    expect((await integrarArqueosEnPeriodoAction('periodo-1')).success).toBe(true);
    expect(mockPrisma.aperturaPeriodo.update).toHaveBeenCalledWith(expect.objectContaining({
      data: { detalleJson: expect.objectContaining({ ventasPorMetodoPago: { efectivo: 500 } }) },
    }));
  });

});
