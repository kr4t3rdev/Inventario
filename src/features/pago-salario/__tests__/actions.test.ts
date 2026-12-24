/**
 * @description Tests unitarios para Server Actions de pago de salarios.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('@/lib/server-actions/get-current-user');
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/services/tenant-scope', () => ({
  requireTenant: vi.fn(() => 'tenant-test'),
  requireFeature: vi.fn(),
  requirePermission: vi.fn(),
}));
vi.mock('@/lib/prisma', () => ({
  prisma: {
    $transaction: vi.fn(),
    $executeRaw: vi.fn(),
    $queryRaw: vi.fn(),
    pagosalario: {
      findMany: vi.fn(),
      findFirst: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
      deleteMany: vi.fn(),
    },
    empleado: { findFirst: vi.fn() },
    nominaConfig: { findUnique: vi.fn() },
    reconciliacionGasto: {
      findMany: vi.fn(),
      findFirst: vi.fn().mockResolvedValue(null),
      deleteMany: vi.fn(),
    },
    cuentaBancaria: { findMany: vi.fn(), updateMany: vi.fn() },
    cuentaPorPagar: { findUnique: vi.fn(), update: vi.fn() },
  },
}));

import { getCurrentUser } from '@/lib/server-actions/get-current-user';
import { prisma } from '@/lib/prisma';
import {
  requireFeature,
  requirePermission,
} from '@/lib/services/tenant-scope';
import {
  getPagoSalariosAction,
  getPagoSalarioByIdAction,
  createPagoSalarioAction,
  updatePagoSalarioAction,
  deletePagoSalarioAction,
} from '@/features/pago-salario/actions';
import type { AuthenticatedUser } from '@/lib/auth-middleware';

const mockUser: AuthenticatedUser = {
  userId: 'user-1', name: 'Test', email: 'test@test.com',
  role: 'admin', isActive: true, tenantId: 'tenant-test', tenantRole: 'manager',
};

describe('PagoSalario Server Actions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(prisma.$transaction).mockImplementation(async (callback: any) => callback(prisma));
  });

  describe('getPagoSalariosAction', () => {
    it('retorna lista del tenant', async () => {
      vi.mocked(getCurrentUser).mockResolvedValue(mockUser);
      vi.mocked(prisma.pagosalario.findMany).mockResolvedValue([]);
      const result = await getPagoSalariosAction();
      expect(result.success).toBe(true);
      expect(requireFeature).toHaveBeenCalledWith(
        mockUser,
        'empleados',
        'gestionar pagos de empleados',
      );
    });
  });

  describe('getPagoSalarioByIdAction', () => {
    it('retorna pago por ID', async () => {
      vi.mocked(getCurrentUser).mockResolvedValue(mockUser);
      vi.mocked(prisma.pagosalario.findFirst).mockResolvedValue({ pgId: 'pg-1' } as any);
      const result = await getPagoSalarioByIdAction('pg-1');
      expect(result.success).toBe(true);
    });
  });

  describe('createPagoSalarioAction', () => {
    it('crea pago exitosamente', async () => {
      vi.mocked(getCurrentUser).mockResolvedValue(mockUser);
      vi.mocked(prisma.empleado.findFirst).mockResolvedValue({ empleadoId: 'emp-1' } as any);
      vi.mocked(prisma.pagosalario.create).mockResolvedValue({ pgId: 'pg-1' } as any);
      const result = await createPagoSalarioAction({ empleadoId: 'emp-1', salario: 50000 });
      expect(result.success).toBe(true);
      expect(requireFeature).toHaveBeenCalledWith(
        mockUser,
        'empleados',
        'gestionar pagos de empleados',
      );
      expect(requirePermission).toHaveBeenCalledWith(
        mockUser,
        'rrhh.salarios.crear',
        'crear pagos de salario',
      );
    });

    it('rechaza si empleado no existe', async () => {
      vi.mocked(getCurrentUser).mockResolvedValue(mockUser);
      vi.mocked(prisma.empleado.findFirst).mockResolvedValue(null);
      const result = await createPagoSalarioAction({ empleadoId: 'emp-noexiste', salario: 50000 });
      expect(result.success).toBe(false);
    });
  });

  describe('updatePagoSalarioAction', () => {
    it('actualiza pago exitosamente', async () => {
      vi.mocked(getCurrentUser).mockResolvedValue(mockUser);
      vi.mocked(prisma.pagosalario.findFirst).mockResolvedValue({ pgId: 'pg-1' } as any);
      vi.mocked(prisma.pagosalario.update).mockResolvedValue({} as any);
      const result = await updatePagoSalarioAction({ pgId: 'pg-1', salario: 60000 });
      expect(result.success).toBe(true);
    });
  });

  describe('deletePagoSalarioAction', () => {
    it('elimina pago exitosamente', async () => {
      vi.mocked(getCurrentUser).mockResolvedValue(mockUser);
      const tx = {
        $queryRaw: vi.fn((sql: TemplateStringsArray) => Promise.resolve(sql.join('').includes('periodo_contable_versiones') ? [{ version: 0 }] : [])),
        $executeRaw: vi.fn().mockResolvedValue(1),
        asiento: { findMany: vi.fn().mockResolvedValue([]) },
        pagosalario: {
          findFirst: vi.fn().mockResolvedValue({ pgId: 'pg-1' }),
          deleteMany: vi.fn().mockResolvedValue({ count: 1 }),
        },
        reconciliacionGasto: {
          findMany: vi.fn().mockResolvedValue([]),
          deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
        },
        cuentaBancaria: {
          findMany: vi.fn().mockResolvedValue([{ cuentaId: 'account-1', moneda: 'CUP' }]),
          updateMany: vi.fn(),
        },
        cuentaPorPagar: { findUnique: vi.fn(), update: vi.fn() },
      };
      vi.mocked(prisma.$transaction).mockImplementation(async (callback: any) => callback(tx));
      const result = await deletePagoSalarioAction('pg-1');
      expect(result.success).toBe(true);
      expect(tx.pagosalario.deleteMany).toHaveBeenCalledWith({
        where: { tenantId: 'tenant-test', pgId: 'pg-1' },
      });
    });

    it('revierte el saldo bancario enlazado antes de eliminar', async () => {
      vi.mocked(getCurrentUser).mockResolvedValue(mockUser);
      const tx = {
        $queryRaw: vi.fn((sql: TemplateStringsArray) => Promise.resolve(sql.join('').includes('periodo_contable_versiones') ? [{ version: 0 }] : [])),
        $executeRaw: vi.fn().mockResolvedValue(1),
        asiento: { findMany: vi.fn().mockResolvedValue([]) },
        pagosalario: {
          findFirst: vi.fn().mockResolvedValue({ pgId: 'pg-1' }),
          deleteMany: vi.fn().mockResolvedValue({ count: 1 }),
        },
        reconciliacionGasto: {
          findMany: vi.fn().mockResolvedValue([
            {
              reconciliacionId: 'rec-1',
              fechaReconciliacion: new Date('2026-01-01T00:00:00Z'),
              cuentaId: 'account-1',
              monto: 200,
              montoConvertido: 240,
              cuentaPorPagarId: null,
              moneda: 'USD',
              tasaCambio: 1.2,
            },
          ]),
          deleteMany: vi.fn().mockResolvedValue({ count: 1 }),
        },
        cuentaBancaria: {
          findMany: vi.fn().mockResolvedValue([{ cuentaId: 'account-1', moneda: 'CUP' }]),
          updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        },
        evidenciaReversoBancario: { createMany: vi.fn() },
        cuentaPorPagar: { findUnique: vi.fn(), update: vi.fn() },
      };
      vi.mocked(prisma.$transaction).mockImplementation(async (callback: any) => callback(tx));

      const result = await deletePagoSalarioAction('pg-1');

      expect(result.success, JSON.stringify(result)).toBe(true);
      expect(tx.evidenciaReversoBancario.createMany).toHaveBeenCalledWith({ data: [expect.objectContaining({ origenId: 'rec-1', cuentaId: 'account-1' })] });
      expect(tx.cuentaBancaria.updateMany).toHaveBeenCalledWith({
        where: { cuentaId: 'account-1', tenantId: 'tenant-test' },
        data: { saldo: { increment: 240 } },
      });
    });
  });

  describe('horas extras (B-05): separación horas/dinero', () => {
    it('create calcula el monto desde la tarifa del salario base del empleado', async () => {
      vi.mocked(getCurrentUser).mockResolvedValue(mockUser);
      vi.mocked(prisma.empleado.findFirst).mockResolvedValue({
        empleadoId: 'emp-1',
        salarioBases: 1920,
      } as never);
      vi.mocked(prisma.pagosalario.create).mockResolvedValue({ pgId: 'pg-1' } as never);

      const result = await createPagoSalarioAction({
        empleadoId: 'emp-1',
        salario: 25000,
        horasExtras: 6,
      });

      expect(result.success).toBe(true);
      // 6 h × (1920/192) × 1.5 = 90
      const data = vi.mocked(prisma.pagosalario.create).mock.calls[0][0].data;
      expect(data).toMatchObject({ horasExtrasHoras: 6, montoHorasExtras: 90 });
      expect((data as Record<string, unknown>).horasExtras).toBeUndefined();
    });

    it('create sin salario base registrado deja el monto en 0 (no inventa dinero)', async () => {
      vi.mocked(getCurrentUser).mockResolvedValue(mockUser);
      vi.mocked(prisma.empleado.findFirst).mockResolvedValue({
        empleadoId: 'emp-1',
        salarioBases: 0,
      } as never);
      vi.mocked(prisma.pagosalario.create).mockResolvedValue({ pgId: 'pg-1' } as never);

      const result = await createPagoSalarioAction({
        empleadoId: 'emp-1',
        salario: 25000,
        horasExtras: 6,
      });

      expect(result.success).toBe(true);
      const data = vi.mocked(prisma.pagosalario.create).mock.calls[0][0].data;
      expect(data).toMatchObject({ horasExtrasHoras: 6, montoHorasExtras: 0 });
    });

    it('update recalcula el monto cuando se editan las horas', async () => {
      vi.mocked(getCurrentUser).mockResolvedValue(mockUser);
      vi.mocked(prisma.pagosalario.findFirst).mockResolvedValue({
        pgId: 'pg-1',
        empleadoId: 'emp-1',
      } as never);
      vi.mocked(prisma.empleado.findFirst).mockResolvedValue({
        empleadoId: 'emp-1',
        salarioBases: 1920,
      } as never);
      vi.mocked(prisma.pagosalario.update).mockResolvedValue({} as never);

      const result = await updatePagoSalarioAction({ pgId: 'pg-1', horasExtras: 10 });

      expect(result.success).toBe(true);
      const data = vi.mocked(prisma.pagosalario.update).mock.calls[0][0].data;
      expect(data).toMatchObject({ horasExtrasHoras: 10, montoHorasExtras: 150 });
    });

    it('update sin horasExtras no toca los campos nuevos', async () => {
      vi.mocked(getCurrentUser).mockResolvedValue(mockUser);
      vi.mocked(prisma.pagosalario.findFirst).mockResolvedValue({
        pgId: 'pg-1',
        empleadoId: 'emp-1',
      } as never);
      vi.mocked(prisma.pagosalario.update).mockResolvedValue({} as never);

      const result = await updatePagoSalarioAction({ pgId: 'pg-1', salario: 60000 });

      expect(result.success).toBe(true);
      const data = vi.mocked(prisma.pagosalario.update).mock.calls[0][0].data;
      expect(data).not.toHaveProperty('horasExtrasHoras');
      expect(data).not.toHaveProperty('montoHorasExtras');
    });
  });

  describe('NominaConfig del tenant (F-5)', () => {
    it('create usa la tarifa configurada del tenant', async () => {
      vi.mocked(getCurrentUser).mockResolvedValue(mockUser);
      vi.mocked(prisma.empleado.findFirst).mockResolvedValue({
        empleadoId: 'emp-1',
        salarioBases: 1920,
      } as never);
      vi.mocked(prisma.nominaConfig.findUnique).mockResolvedValue({
        tenantId: 'tenant-test',
        tarifaHoraExtra: 2,
        horasMensualesEstandar: 192,
        monedaPago: 'CUP',
      } as never);
      vi.mocked(prisma.pagosalario.create).mockResolvedValue({ pgId: 'pg-1' } as never);

      const result = await createPagoSalarioAction({
        empleadoId: 'emp-1',
        salario: 25000,
        horasExtras: 40,
      });

      expect(result.success).toBe(true);
      expect(prisma.nominaConfig.findUnique).toHaveBeenCalledWith({
        where: { tenantId: 'tenant-test' },
      });
      const data = vi.mocked(prisma.pagosalario.create).mock.calls[0][0].data;
      // 40 h × (1920/192) × 2.0 = 800
      expect(data).toMatchObject({ horasExtrasHoras: 40, montoHorasExtras: 800 });
    });

    it('create sin config cae a los defaults (1.5 / 192)', async () => {
      vi.mocked(getCurrentUser).mockResolvedValue(mockUser);
      vi.mocked(prisma.empleado.findFirst).mockResolvedValue({
        empleadoId: 'emp-1',
        salarioBases: 1920,
      } as never);
      vi.mocked(prisma.nominaConfig.findUnique).mockResolvedValue(null as never);
      vi.mocked(prisma.pagosalario.create).mockResolvedValue({ pgId: 'pg-1' } as never);

      const result = await createPagoSalarioAction({
        empleadoId: 'emp-1',
        salario: 25000,
        horasExtras: 40,
      });

      expect(result.success).toBe(true);
      const data = vi.mocked(prisma.pagosalario.create).mock.calls[0][0].data;
      // 40 h × (1920/192) × 1.5 = 600 — paridad byte-a-byte sin config
      expect(data).toMatchObject({ horasExtrasHoras: 40, montoHorasExtras: 600 });
    });

    it('update recalcula con la config del tenant al editar horas', async () => {
      vi.mocked(getCurrentUser).mockResolvedValue(mockUser);
      vi.mocked(prisma.pagosalario.findFirst).mockResolvedValue({
        pgId: 'pg-1',
        empleadoId: 'emp-1',
      } as never);
      vi.mocked(prisma.empleado.findFirst).mockResolvedValue({
        empleadoId: 'emp-1',
        salarioBases: 1920,
      } as never);
      vi.mocked(prisma.nominaConfig.findUnique).mockResolvedValue({
        tenantId: 'tenant-test',
        tarifaHoraExtra: 2,
        horasMensualesEstandar: 192,
        monedaPago: 'CUP',
      } as never);
      vi.mocked(prisma.pagosalario.update).mockResolvedValue({} as never);

      const result = await updatePagoSalarioAction({ pgId: 'pg-1', horasExtras: 10 });

      expect(result.success).toBe(true);
      const data = vi.mocked(prisma.pagosalario.update).mock.calls[0][0].data;
      // 10 h × (1920/192) × 2.0 = 200
      expect(data).toMatchObject({ horasExtrasHoras: 10, montoHorasExtras: 200 });
    });
  });

  describe('auth requerido', () => {
    it('retorna AUTH_REQUIRED', async () => {
      vi.mocked(getCurrentUser).mockResolvedValue(null);
      const result = await getPagoSalariosAction();
      expect(result.success).toBe(false);
    });
  });

  describe('plan básico integrado en empleados', () => {
    it('permite pagos con empleados:true aunque nomina:false', async () => {
      const basicPlanUser: AuthenticatedUser = {
        ...mockUser,
        role: 'regularUser',
        tenantRole: 'manager',
        planFeatures: {
          empleados: true,
          nomina: false,
          asistencia: false,
          vacaciones: false,
        },
      };

      vi.mocked(getCurrentUser).mockResolvedValue(basicPlanUser);
      vi.mocked(prisma.pagosalario.findMany).mockResolvedValue([]);

      const result = await getPagoSalariosAction();

      expect(result.success).toBe(true);
      expect(requireFeature).toHaveBeenCalledWith(
        basicPlanUser,
        'empleados',
        'gestionar pagos de empleados',
      );
    });
  });
});
