/**
 * @description Tests unitarios para Server Actions de mermas.
 */
import { Prisma } from '@/generated/prisma/client';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { expectActionFailure, expectActionSuccess } from "@/test/action-response";

vi.mock('@/lib/server-actions/get-current-user');
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/notificaciones-utils', () => ({ notificarMerma: vi.fn() }));
vi.mock('@/lib/services/stock-ubicacion-service', () => ({
	upsertStockUbicacion: vi.fn(async (_tx, opts) => { opts.onDetalleDelta?.("hoja-" + opts.ubicacionId, opts.delta); }),
}));
vi.mock('@/features/contabilidad-formal/services/inventory-adjustment-posting-service', () => ({
	emitirReconocimientoMerma: vi.fn(),
	emitirProduccionInventario: vi.fn(),
	revertirMermaContableEnTransaccion: vi.fn(),
}));

const { mockTx } = vi.hoisted(() => ({
	mockTx: {
		merma: {
			updateMany: vi.fn(async () => ({ count: 1 })),
			create: vi.fn(),
			delete: vi.fn(),
			update: vi.fn(),
		},
		producto: {
			findFirst: vi.fn(async () => ({ id: "prod-1" })),
			update: vi.fn(),
		},
		almacen: { findFirst: vi.fn(async () => ({ almacenId: "alm-1" })) },
		stockMoveLine: {
			upsert: vi.fn(),
			findMany: vi.fn().mockResolvedValue([]),
			count: vi.fn(),
			aggregate: vi.fn(),
		},
		ajusteInventario: {
			create: vi.fn(),
			findMany: vi.fn(),
			updateMany: vi.fn().mockResolvedValue({ count: 1 }),
		},
		stockUbicacion: {
			findUnique: vi.fn().mockResolvedValue({ cantidad: 50 }),
		},
	},
}));

vi.mock('@/lib/prisma', () => ({
  prisma: {
    merma: {
      findMany: vi.fn(),
      findFirst: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
      count: vi.fn(),
    },
    producto: {
      findUnique: vi.fn(),
      findFirst: vi.fn(),
      update: vi.fn(),
    },
    almacen: { findFirst: vi.fn() },
    stockUbicacion: {
      findUnique: vi.fn(),
    },
    $transaction: vi.fn((args: any) => typeof args === 'function' ? args(mockTx) : Promise.all(args)),
    $queryRaw: vi.fn(),
  },
}));

import { getCurrentUser } from '@/lib/server-actions/get-current-user';
import { prisma } from '@/lib/prisma';
import { notificarMerma } from '@/lib/notificaciones-utils';
import { upsertStockUbicacion } from '@/lib/services/stock-ubicacion-service';
import {
  emitirReconocimientoMerma,
  revertirMermaContableEnTransaccion,
} from '@/features/contabilidad-formal/services/inventory-adjustment-posting-service';
import {
  getMermasAction,
  getMermaByIdAction,
  createMermaAction,
  updateMermaAction,
  deleteMermaAction,
  getMermaStatsAction,
} from '@/features/mermas/actions';
import type { AuthenticatedUser } from '@/lib/auth-middleware';

const mockUser: AuthenticatedUser = {
  userId: 'user-1', name: 'Test', email: 'test@test.com',
  role: 'admin', isActive: true, tenantId: 'tenant-test', tenantRole: 'manager',
};

const mockMermaRow = {
  mermaId: 'mer-1',
  tenantId: 'tenant-test',
  productoId: 'prod-1',
  cantidad: 5,
  motivo: 'Producto dañado',
  almacenId: 'alm-1',
  creadoPorId: 'user-1',
  createdAt: new Date(),
  updatedAt: new Date(),
  costoTotal: new Prisma.Decimal(5000),
  producto: { id: 'prod-1', nombre: 'Producto Test' },
};

const mockProducto = {
  id: 'prod-1',
  stock: 50,
  precioCosto: 1000,
  tenantId: 'tenant-test',
  almacenId: 'alm-1',
};

describe('Mermas Server Actions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getCurrentUser).mockResolvedValue(mockUser);
    vi.mocked(prisma.almacen.findFirst).mockResolvedValue({ almacenId: 'alm-1' } as never);
    vi.mocked(revertirMermaContableEnTransaccion).mockResolvedValue(undefined);
    mockTx.ajusteInventario.create.mockResolvedValue({ id: 'aj-1', createdAt: new Date() });
  });

  describe('getMermasAction', () => {
    it('retorna lista del tenant', async () => {
      vi.mocked(getCurrentUser).mockResolvedValue(mockUser);
      vi.mocked(prisma.merma.findMany).mockResolvedValue([mockMermaRow]);
      const result = await getMermasAction();
      expect(result.success).toBe(true);
      expect(expectActionSuccess(result).data).toHaveLength(1);
    });
  });

  describe('getMermaByIdAction', () => {
    it('retorna merma por ID', async () => {
      vi.mocked(getCurrentUser).mockResolvedValue(mockUser);
      vi.mocked(prisma.merma.findFirst).mockResolvedValue(mockMermaRow);
      const result = await getMermaByIdAction('mer-1');
      expect(result.success).toBe(true);
    });
  });

  describe('createMermaAction', () => {
    it('crea merma y decrementa stock', async () => {
      vi.mocked(getCurrentUser).mockResolvedValue(mockUser);
      vi.mocked(prisma.producto.findUnique).mockResolvedValue(mockProducto as any);
      vi.mocked(prisma.stockUbicacion.findUnique).mockResolvedValue({ cantidadDisponible: 50 } as any);
      mockTx.merma.create.mockResolvedValue(mockMermaRow);
      vi.mocked(notificarMerma).mockResolvedValue(undefined);

      const result = await createMermaAction({ productoId: 'prod-1', cantidad: 5, motivo: 'Dañado' });

      expect(result.success).toBe(true);
      expect(notificarMerma).toHaveBeenCalled();
      expect(upsertStockUbicacion).toHaveBeenCalledWith(
        mockTx,
        expect.objectContaining({
          productoId: 'prod-1',
          tipoUbicacion: 'almacen',
          delta: -5,
        }),
      );
      expect(mockTx.stockMoveLine.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            eventoKey: expect.objectContaining({
              tenantId: 'tenant-test',
              tipoOrigen: 'MERMA',
              origenId: 'mer-1',
            }),
          }),
          create: expect.objectContaining({
            cantidad: -5,
            costoUnitario: 1000,
            secuencia: 'SALIDA-0-HOJA-0',
          }),
          update: {},
        }),
      );
      // Puente legacy: la merma crea su ajuste espejo con motivo de catálogo
      expect(mockTx.ajusteInventario.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          tenantId: 'tenant-test',
          productoId: 'prod-1',
          motivo: 'DANO',
          diferencia: -5,
          origenMermaId: 'mer-1',
          estado: 'APLICADO',
        }),
      });
    });

    it('rechaza si el producto no existe', async () => {
      vi.mocked(getCurrentUser).mockResolvedValue(mockUser);
      vi.mocked(prisma.producto.findUnique).mockResolvedValue(null);

      const result = await createMermaAction({ productoId: 'prod-noexiste', cantidad: 5 });

      expect(result.success).toBe(false);
      expect(expectActionFailure(result).error!.message).toContain('Producto no encontrado');
    });

    it('rechaza un almacén de otro tenant aunque el producto sí pertenezca al tenant', async () => {
      vi.mocked(getCurrentUser).mockResolvedValue(mockUser);
      vi.mocked(prisma.producto.findUnique).mockResolvedValue(mockProducto as any);
      vi.mocked(prisma.almacen.findFirst).mockResolvedValue(null);

      const result = await createMermaAction({
        productoId: 'prod-1',
        cantidad: 1,
        almacenId: 'alm-foreign',
      });

      expect(result.success).toBe(false);
      expect(expectActionFailure(result).error!.code).toBe('NOT_FOUND');
      expect(prisma.stockUbicacion.findUnique).not.toHaveBeenCalled();
    });

    it('rechaza si stock es insuficiente', async () => {
      vi.mocked(getCurrentUser).mockResolvedValue(mockUser);
      vi.mocked(prisma.producto.findUnique).mockResolvedValue({ ...mockProducto, stock: 2 } as any);
      vi.mocked(prisma.stockUbicacion.findUnique).mockResolvedValue({ cantidadDisponible: 2 } as any);

      const result = await createMermaAction({ productoId: 'prod-1', cantidad: 5 });

      expect(result.success).toBe(false);
      expect(expectActionFailure(result).error!.code).toBe('STOCK_INSUFICIENTE');
    });

    it('(RETIRE LEGACY) con almacén no escribe Producto.stock', async () => {
      vi.mocked(getCurrentUser).mockResolvedValue(mockUser);
      vi.mocked(prisma.producto.findUnique).mockResolvedValue(mockProducto as any);
      vi.mocked(prisma.stockUbicacion.findUnique).mockResolvedValue({
        cantidadDisponible: 10,
      } as any);
      mockTx.merma.create.mockResolvedValue({
        ...mockMermaRow,
        almacenId: 'alm-1',
      });
      vi.mocked(notificarMerma).mockResolvedValue(undefined);

      const result = await createMermaAction({
        productoId: 'prod-1',
        cantidad: 5,
        almacenId: 'alm-1',
      });

      expect(result.success).toBe(true);
      expect(mockTx.producto.update).not.toHaveBeenCalled();
      expect(upsertStockUbicacion).toHaveBeenCalledWith(
        mockTx,
        expect.objectContaining({
          productoId: 'prod-1',
          tipoUbicacion: 'almacen',
          ubicacionId: 'alm-1',
          delta: -5,
        }),
      );
    });
  });

  describe('updateMermaAction', () => {
    it('actualiza solo motivo', async () => {
      vi.mocked(getCurrentUser).mockResolvedValue(mockUser);
      vi.mocked(prisma.merma.findFirst).mockResolvedValue({ mermaId: 'mer-1', productoId: 'prod-1', cantidad: 5, tenantId: 'tenant-test', almacenId: 'alm-1' } as any);
      vi.mocked(prisma.merma.update).mockResolvedValue(mockMermaRow);

      const result = await updateMermaAction({ mermaId: 'mer-1', motivo: 'Nuevo motivo' });

      expect(result.success).toBe(true);
      expect(upsertStockUbicacion).not.toHaveBeenCalled();
    });

    it('(RETIRE LEGACY) update con almacén no escribe Producto.stock', async () => {
      vi.mocked(getCurrentUser).mockResolvedValue(mockUser);
      vi.mocked(prisma.merma.findFirst).mockResolvedValue({
        mermaId: 'mer-1',
        productoId: 'prod-1',
        cantidad: 5,
        tenantId: 'tenant-test',
        almacenId: 'alm-1',
      } as any);
      vi.mocked(prisma.producto.findFirst).mockResolvedValue(mockProducto as any);
      vi.mocked(prisma.stockUbicacion.findUnique).mockResolvedValue({ cantidadDisponible: 20 } as any);
      mockTx.merma.update.mockResolvedValue(mockMermaRow);
      mockTx.ajusteInventario.create.mockResolvedValue({ id: 'aj-new', createdAt: new Date() });

      const result = await updateMermaAction({ mermaId: 'mer-1', cantidad: 7 });

      expect(result.success).toBe(true);
      expect(revertirMermaContableEnTransaccion).toHaveBeenCalledWith(
        mockTx,
        expect.objectContaining({ tenantId: 'tenant-test', userId: 'user-1' }),
        'mer-1',
      );
      expect(vi.mocked(revertirMermaContableEnTransaccion).mock.invocationCallOrder[0]).toBeLessThan(
        vi.mocked(upsertStockUbicacion).mock.invocationCallOrder[0],
      );
      expect(emitirReconocimientoMerma).toHaveBeenCalledWith(
        mockTx,
        expect.objectContaining({ tenantId: 'tenant-test', userId: 'user-1' }),
        expect.objectContaining({ ajusteInventarioId: 'aj-new', costoTotal: -7000 }),
      );
      expect(mockTx.producto.update).not.toHaveBeenCalled();
      expect(upsertStockUbicacion).toHaveBeenCalledWith(
        mockTx,
        expect.objectContaining({
          productoId: 'prod-1',
          tipoUbicacion: 'almacen',
          ubicacionId: 'alm-1',
          delta: 5,
        }),
      );
      expect(upsertStockUbicacion).toHaveBeenCalledWith(
        mockTx,
        expect.objectContaining({
          productoId: 'prod-1',
          tipoUbicacion: 'almacen',
          ubicacionId: 'alm-1',
          delta: -7,
        }),
      );
    });

    it('rechaza cambiar a un almacén de otro tenant', async () => {
      vi.mocked(getCurrentUser).mockResolvedValue(mockUser);
      vi.mocked(prisma.merma.findFirst).mockResolvedValue({
        mermaId: 'mer-1',
        productoId: 'prod-1',
        cantidad: 5,
        tenantId: 'tenant-test',
        almacenId: 'alm-1',
      } as any);
      vi.mocked(prisma.almacen.findFirst).mockResolvedValue(null);

      const result = await updateMermaAction({ mermaId: 'mer-1', almacenId: 'alm-foreign' });

      expect(result.success).toBe(false);
      expect(expectActionFailure(result).error!.code).toBe('NOT_FOUND');
      expect(prisma.stockUbicacion.findUnique).not.toHaveBeenCalled();
    });

    it('cambia solo almacén y mueve stock entre ubicaciones', async () => {
      vi.mocked(getCurrentUser).mockResolvedValue(mockUser);
      vi.mocked(prisma.merma.findFirst).mockResolvedValue({
        mermaId: 'mer-1',
        productoId: 'prod-1',
        cantidad: 5,
        tenantId: 'tenant-test',
        almacenId: 'alm-1',
        costoTotal: 5000,
      } as any);
      vi.mocked(prisma.stockUbicacion.findUnique).mockResolvedValue({
        cantidadDisponible: 10,
      } as any);
      mockTx.merma.update.mockResolvedValue({
        ...mockMermaRow,
        almacenId: 'alm-2',
      });

      const result = await updateMermaAction({
        mermaId: 'mer-1',
        almacenId: 'alm-2',
      });

      expect(result.success).toBe(true);
      expect(prisma.stockUbicacion.findUnique).toHaveBeenCalledWith({
        where: {
          productoId_tipoUbicacion_ubicacionId: {
            productoId: 'prod-1',
            tipoUbicacion: 'almacen',
            ubicacionId: 'alm-2',
          },
        },
        select: { cantidadDisponible: true },
      });
      expect(upsertStockUbicacion).toHaveBeenCalledWith(
        mockTx,
        expect.objectContaining({
          productoId: 'prod-1',
          ubicacionId: 'alm-1',
          delta: 5,
        }),
      );
      expect(upsertStockUbicacion).toHaveBeenCalledWith(
        mockTx,
        expect.objectContaining({
          productoId: 'prod-1',
          ubicacionId: 'alm-2',
          delta: -5,
        }),
      );
    });

    it('rechaza cambio solo de almacén si no hay stock suficiente en destino', async () => {
      vi.mocked(getCurrentUser).mockResolvedValue(mockUser);
      vi.mocked(prisma.merma.findFirst).mockResolvedValue({
        mermaId: 'mer-1',
        productoId: 'prod-1',
        cantidad: 5,
        tenantId: 'tenant-test',
        almacenId: 'alm-1',
      } as any);
      vi.mocked(prisma.stockUbicacion.findUnique).mockResolvedValue({
        cantidadDisponible: 2,
      } as any);

      const result = await updateMermaAction({
        mermaId: 'mer-1',
        almacenId: 'alm-2',
      });

      expect(result.success).toBe(false);
      expect(expectActionFailure(result).error?.code).toBe('STOCK_INSUFICIENTE');
    });
  });

  describe('deleteMermaAction', () => {
    it('elimina merma y restaura stock', async () => {
      vi.mocked(getCurrentUser).mockResolvedValue(mockUser);
      vi.mocked(prisma.merma.findFirst).mockResolvedValue({ mermaId: 'mer-1', productoId: 'prod-1', cantidad: 5, almacenId: 'alm-1' } as any);
      mockTx.merma.delete.mockResolvedValue(mockMermaRow);

      const result = await deleteMermaAction('mer-1');
      expect(result.success).toBe(true);
      expect(revertirMermaContableEnTransaccion).toHaveBeenCalledWith(
        mockTx,
        expect.objectContaining({ tenantId: 'tenant-test', userId: 'user-1' }),
        'mer-1',
      );
      expect(emitirReconocimientoMerma).not.toHaveBeenCalled();
    });

    it('(RETIRE LEGACY) delete con almacén no escribe Producto.stock', async () => {
      vi.mocked(getCurrentUser).mockResolvedValue(mockUser);
      vi.mocked(prisma.merma.findFirst).mockResolvedValue({
        mermaId: 'mer-1',
        productoId: 'prod-1',
        cantidad: 5,
        almacenId: 'alm-1',
      } as any);
      mockTx.merma.delete.mockResolvedValue(mockMermaRow);

      const result = await deleteMermaAction('mer-1');

      expect(result.success).toBe(true);
      expect(mockTx.producto.update).not.toHaveBeenCalled();
      expect(upsertStockUbicacion).toHaveBeenCalledWith(
        mockTx,
        expect.objectContaining({
          productoId: 'prod-1',
          tipoUbicacion: 'almacen',
          ubicacionId: 'alm-1',
          delta: 5,
        }),
      );
    });
  });

  describe('getMermaStatsAction', () => {
    it('retorna estadísticas', async () => {
      vi.mocked(getCurrentUser).mockResolvedValue(mockUser);
      vi.mocked(prisma.merma.count).mockResolvedValue(10);
      vi.mocked(prisma.$queryRaw).mockResolvedValue([]);

      const result = await getMermaStatsAction();
      expect(result.success).toBe(true);
    });
  });

  describe('auth requerido', () => {
    it('retorna AUTH_REQUIRED', async () => {
      vi.mocked(getCurrentUser).mockResolvedValue(null);
      const result = await getMermasAction();
      expect(result.success).toBe(false);
      expect(expectActionFailure(result).error!.code).toBe('AUTH_REQUIRED');
    });
  });
});

describe('Mermas: compensación kardex en ciclo de vida', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it('editar cantidad revierte el movimiento original y registra el nuevo en kardex', async () => {
    vi.mocked(getCurrentUser).mockResolvedValue(mockUser);
    vi.mocked(prisma.merma.findFirst).mockResolvedValue({
      mermaId: 'mer-1', tenantId: 'tenant-test', productoId: 'prod-1',
      cantidad: 3, almacenId: 'alm-1',
    } as any);
    vi.mocked(prisma.producto.findFirst).mockResolvedValue({ precioCosto: 1000 } as any);
    vi.mocked(prisma.stockUbicacion.findUnique).mockResolvedValue({ cantidadDisponible: 50 } as any);
    mockTx.merma.update.mockResolvedValue({});
    mockTx.stockMoveLine.findMany.mockResolvedValue([
      { id: 'm-1', productoId: 'prod-1', tipoUbicacion: 'almacen', ubicacionId: 'alm-1', cantidad: -3, costoUnitario: 1000, secuencia: 'SALIDA-0', createdAt: new Date() },
    ]);

    const result = await updateMermaAction({ mermaId: 'mer-1', cantidad: 8 } as any);

    expect(result.success).toBe(true);
    const secuencias = mockTx.stockMoveLine.upsert.mock.calls.map(
      (c: any) => c[0].where.eventoKey.secuencia,
    );
    expect(secuencias).toContain('REV-SALIDA-0');
    expect(secuencias).toContain('SALIDA-1-HOJA-0');
    const compensacion = mockTx.stockMoveLine.upsert.mock.calls.find(
      (c: any) => c[0].where.eventoKey.secuencia === 'REV-SALIDA-0',
    );
    expect(compensacion![0].create.cantidad).toBe(3);
    const nueva = mockTx.stockMoveLine.upsert.mock.calls.find(
      (c: any) => c[0].where.eventoKey.secuencia === 'SALIDA-1-HOJA-0',
    );
    expect(nueva![0].create.cantidad).toBe(-8);
  });

  it('eliminar merma revierte kardex antes de borrar', async () => {
    vi.mocked(getCurrentUser).mockResolvedValue(mockUser);
    vi.mocked(prisma.merma.findFirst).mockResolvedValue({
      mermaId: 'mer-1', tenantId: 'tenant-test', productoId: 'prod-1',
      cantidad: 5, almacenId: 'alm-1',
    } as any);
    mockTx.stockMoveLine.findMany.mockResolvedValue([
      { id: 'm-1', productoId: 'prod-1', tipoUbicacion: 'almacen', ubicacionId: 'alm-1', cantidad: -5, costoUnitario: 1000, secuencia: 'SALIDA-0', createdAt: new Date() },
    ]);

    const result = await deleteMermaAction('mer-1');

    expect(result.success).toBe(true);
    expect(mockTx.merma.delete).toHaveBeenCalledWith({ where: { mermaId: 'mer-1' } });
    const secuencias = mockTx.stockMoveLine.upsert.mock.calls.map(
      (c: any) => c[0].where.eventoKey.secuencia,
    );
    expect(secuencias).toContain('REV-SALIDA-0');
  });
});

describe('Mermas: espejo en AjusteInventario', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it('eliminar merma anula su ajuste espejo', async () => {
    vi.mocked(getCurrentUser).mockResolvedValue(mockUser);
    vi.mocked(prisma.merma.findFirst).mockResolvedValue({
      mermaId: 'mer-1', tenantId: 'tenant-test', productoId: 'prod-1',
      cantidad: 5, almacenId: 'alm-1',
    } as any);
    mockTx.stockMoveLine.findMany.mockResolvedValue([]);

    const result = await deleteMermaAction('mer-1');

    expect(result.success).toBe(true);
    expect(mockTx.ajusteInventario.updateMany).toHaveBeenCalledWith({
      where: { tenantId: 'tenant-test', origenMermaId: 'mer-1' },
      data: { estado: 'ANULADO' },
    });
  });
});
