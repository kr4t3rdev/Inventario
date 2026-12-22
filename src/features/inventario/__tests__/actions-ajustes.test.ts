import { describe, expect, it, beforeEach, vi } from 'vitest';
import { expectActionFailure, expectActionSuccess } from "@/test/action-response";

vi.mock('@/lib/server-actions/get-current-user');
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

const { mockTx } = vi.hoisted(() => ({
	mockTx: {
		conteoInventario: { findFirst: vi.fn() },
		almacen: { findFirst: vi.fn(async () => ({ almacenId: 'alm-1' })) },
		puntoDeVenta: { findFirst: vi.fn(async () => ({ pvId: 'pv-1' })) },
		producto: { findFirst: vi.fn(async () => ({ id: 'prod-1' })) },
		stockUbicacion: { updateMany: vi.fn(async () => ({ count: 1 })), createMany: vi.fn(async () => ({ count: 1 })) },
		ajusteInventario: {
			create: vi.fn(),
			update: vi.fn(),
			updateMany: vi.fn(),
			findFirst: vi.fn(),
		},
		stockMoveLine: {
			upsert: vi.fn(),
			findMany: vi.fn().mockResolvedValue([]),
			count: vi.fn(),
			aggregate: vi.fn(),
		},
	},
}));

vi.mock('@/lib/prisma', () => ({
	prisma: {
		almacen: { findFirst: vi.fn(async () => ({ almacenId: 'alm-1' })) },
		puntoDeVenta: { findFirst: vi.fn(async () => ({ pvId: 'pv-1' })) },
		producto: { findFirst: vi.fn() },
		stockUbicacion: { findUnique: vi.fn() },
		conteoInventario: { findFirst: vi.fn() },
		ajusteInventario: { findFirst: vi.fn() },
		$transaction: vi.fn((cb: any) => cb(mockTx)),
	},
}));
vi.mock('@/lib/services/stock-ubicacion-service', () => ({
	upsertStockUbicacion: vi.fn(async (_tx, opts) => { if (opts.tipoUbicacion === "almacen") opts.onDetalleDelta?.("hoja-1", opts.delta); }),
}));

import { getCurrentUser } from '@/lib/server-actions/get-current-user';
import { prisma } from '@/lib/prisma';
import { upsertStockUbicacion } from '@/lib/services/stock-ubicacion-service';
import {
	anularAjusteAction,
	createAjusteAction,
	getStockParaAjusteAction,
} from '@/features/inventario/actions-ajustes';

const mockUser = {
	userId: 'user-1',
	tenantId: 'tenant-1',
	role: 'user',
	planFeatures: { 'ajustes-inventario': true },
} as any;

const baseInput = {
	productoId: 'prod-1',
	tipoUbicacion: 'almacen',
	ubicacionId: 'alm-1',
	motivo: 'DANO',
	cantidadContada: 7,
} as const;

describe('createAjusteAction', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mockTx.conteoInventario.findFirst.mockResolvedValue(null);
		vi.mocked(getCurrentUser).mockResolvedValue(mockUser);
		vi.mocked(prisma.producto.findFirst).mockResolvedValue({
			id: 'prod-1',
			precioCosto: 120,
			tenantId: 'tenant-1',
		} as any);
		vi.mocked(prisma.stockUbicacion.findUnique).mockResolvedValue({
			cantidad: 10,
		} as any);
		mockTx.conteoInventario.findFirst.mockResolvedValue(null);
		mockTx.ajusteInventario.create.mockResolvedValue({ id: 'aj-1' } as any);
	});

	it('traduce conflicto de escritura del COMMIT en alta', async () => {
		vi.mocked(prisma.$transaction).mockRejectedValueOnce(Object.assign(new Error('TransactionWriteConflict'), {
			name: 'DriverAdapterError', cause: { kind: 'TransactionWriteConflict', originalCode: '40001' },
		}));
		expect(await createAjusteAction(baseInput as any)).toMatchObject({ success: false, error: { code: 'CONFLICT' } });
	});

	it('crea el ajuste, mueve stock y kardex con la diferencia', async () => {
		const result = await createAjusteAction(baseInput as any);

		expect(result.success).toBe(true);
		expect(mockTx.ajusteInventario.create).toHaveBeenCalledWith({
			data: expect.objectContaining({
				tenantId: 'tenant-1',
				productoId: 'prod-1',
				motivo: 'DANO',
				cantidadTeorica: 10,
				cantidadContada: 7,
				diferencia: -3,
				costoUnitario: 120,
				costoTotal: -360,
				estado: 'APLICADO',
			}),
		});
		expect(upsertStockUbicacion).toHaveBeenCalledWith(
			mockTx,
			expect.objectContaining({ modo: 'increment', delta: -3 }),
		);
		expect(mockTx.stockMoveLine.upsert).toHaveBeenCalledWith(
			expect.objectContaining({
				where: {
					eventoKey: expect.objectContaining({ tipoOrigen: 'AJUSTE', origenId: 'aj-1' }),
				},
				create: expect.objectContaining({ cantidad: -3, costoUnitario: 120 }),
			}),
		);
	});

	it('rechaza un motivo fuera del catálogo', async () => {
		const result = await createAjusteAction({ ...baseInput, motivo: 'Cualquiera' } as any);
		expect(result.success).toBe(false);
		expect(mockTx.ajusteInventario.create).not.toHaveBeenCalled();
	});

	it('rechaza ajuste sin diferencia', async () => {
		const result = await createAjusteAction({ ...baseInput, cantidadContada: 10 } as any);
		expect(result.success).toBe(false);
		expect(expectActionFailure(result).error?.code).toBe('SIN_DIFERENCIA');
	});

	it('bloquea el ajuste manual si hay un conteo activo en la ubicación', async () => {
		mockTx.conteoInventario.findFirst.mockResolvedValue({ id: 'c-1' } as any);

		const result = await createAjusteAction(baseInput as any);

		expect(result.success).toBe(false);
		expect(expectActionFailure(result).error?.code).toBe('CONTEO_ACTIVO');
	});

	it('rechaza sin feature del plan', async () => {
		vi.mocked(getCurrentUser).mockResolvedValue({
			...mockUser,
			planFeatures: { 'ajustes-inventario': false },
		});

		const result = await createAjusteAction(baseInput as any);

		expect(result.success).toBe(false);
		expect(expectActionFailure(result).error?.code).toBe('FEATURE_NOT_AVAILABLE');
	});
});

describe('anularAjusteAction', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mockTx.conteoInventario.findFirst.mockResolvedValue(null);
		mockTx.ajusteInventario.updateMany.mockResolvedValue({ count: 1 });
		vi.mocked(getCurrentUser).mockResolvedValue(mockUser);
	});

	it.each(['APLICADO', 'ANULADO'])('traduce conflicto del COMMIT al anular según estado real %s', async estado => {
		const original = { id: 'aj-1', tenantId: 'tenant-1', estado: 'APLICADO', productoId: 'prod-1',
			tipoUbicacion: 'almacen', ubicacionId: 'alm-1', diferencia: -3 } as any;
		vi.mocked(prisma.ajusteInventario.findFirst).mockResolvedValueOnce(original).mockResolvedValueOnce({ ...original, estado });
		vi.mocked(prisma.$transaction).mockRejectedValueOnce(Object.assign(new Error('TransactionWriteConflict'), {
			name: 'DriverAdapterError', cause: { kind: 'TransactionWriteConflict', originalCode: '40001' },
		}));
		expect(await anularAjusteAction('aj-1')).toMatchObject({
			success: false, error: { code: estado === 'ANULADO' ? 'AJUSTE_NO_ANULABLE' : 'CONFLICT' },
		});
	});

	it('reversa stock y kardex con el costo de la línea original', async () => {
		vi.mocked(prisma.ajusteInventario.findFirst).mockResolvedValue({
			id: 'aj-1',
			tenantId: 'tenant-1',
			estado: 'APLICADO',
			productoId: 'prod-1',
			tipoUbicacion: 'almacen',
			ubicacionId: 'alm-1',
			ubicacionHijaId: 'estante-1',
			diferencia: -3,
		} as any);
		mockTx.stockMoveLine.findMany.mockResolvedValue([
			{
				id: 'm-1',
				productoId: 'prod-1',
				tipoUbicacion: 'almacen',
				ubicacionId: 'alm-1',
				ubicacionHijaId: 'estante-1',
				cantidad: -3,
				costoUnitario: 120,
				secuencia: 'AJUSTE-0',
				createdAt: new Date(),
			},
		] as any);

		const result = await anularAjusteAction('aj-1');

		expect(result.success).toBe(true);
		expect(upsertStockUbicacion).toHaveBeenCalledWith(
			mockTx,
			expect.objectContaining({ modo: 'increment', delta: 3, ubicacionHijaId: 'estante-1' }),
		);
		expect(mockTx.stockMoveLine.upsert).toHaveBeenCalledWith(
			expect.objectContaining({
				create: expect.objectContaining({
					cantidad: 3,
					ubicacionHijaId: 'estante-1',
					costoUnitario: 120,
					secuencia: 'REV-AJUSTE-0',
				}),
			}),
		);
	});

	it('solo anula una vez con dos lecturas simultáneas del ajuste aplicado', async () => {
		vi.mocked(prisma.ajusteInventario.findFirst).mockResolvedValue({
			id: 'aj-1', tenantId: 'tenant-1', estado: 'APLICADO',
			productoId: 'prod-1', tipoUbicacion: 'almacen', ubicacionId: 'alm-1',
			diferencia: 3,
		} as any);
		mockTx.stockMoveLine.findMany.mockResolvedValue([]);
		mockTx.ajusteInventario.updateMany
			.mockResolvedValueOnce({ count: 1 })
			.mockResolvedValueOnce({ count: 0 });

		const resultados = await Promise.all([anularAjusteAction('aj-1'), anularAjusteAction('aj-1')]);

		expect(resultados.filter((r) => r.success)).toHaveLength(1);
		const rechazado = resultados.find((r) => !r.success);
		expect(rechazado && expectActionFailure(rechazado).error?.code).toBe('AJUSTE_NO_ANULABLE');
		expect(upsertStockUbicacion).toHaveBeenCalledTimes(1);
		expect(mockTx.ajusteInventario.updateMany).toHaveBeenCalledWith({
			where: { id: 'aj-1', tenantId: 'tenant-1', estado: 'APLICADO', origenMermaId: null, origenValeId: null, origenConteoId: null },
			data: { estado: 'ANULADO' },
		});
	});

	it('no anula un ajuste ya anulado', async () => {
		vi.mocked(prisma.ajusteInventario.findFirst).mockResolvedValue({
			id: 'aj-1',
			tenantId: 'tenant-1',
			estado: 'ANULADO',
		} as any);

		const result = await anularAjusteAction('aj-1');

		expect(result.success).toBe(false);
	});
});

describe('getStockParaAjusteAction', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mockTx.conteoInventario.findFirst.mockResolvedValue(null);
		vi.mocked(getCurrentUser).mockResolvedValue(mockUser);
	});

	it('devuelve el stock de la ubicación seleccionada', async () => {
		vi.mocked(prisma.producto.findFirst).mockResolvedValue({ id: 'prod-1' } as any);
		vi.mocked(prisma.stockUbicacion.findUnique).mockResolvedValue({
			productoId: 'prod-1',
			cantidad: 8,
			cantidadReservada: 0,
			cantidadDisponible: 8,
		} as any);

		const result = await getStockParaAjusteAction({
			productoId: 'prod-1',
			tipoUbicacion: 'almacen',
			ubicacionId: 'alm-1',
		});

		expect(expectActionSuccess(result).data).toEqual({
			cantidad: 8,
			cantidadDisponible: 8,
		});
	});

	it('devuelve cero cuando el producto no tiene registro en la ubicación', async () => {
		vi.mocked(prisma.producto.findFirst).mockResolvedValue({ id: 'prod-1' } as any);
		vi.mocked(prisma.stockUbicacion.findUnique).mockResolvedValue(null as any);

		const result = await getStockParaAjusteAction({
			productoId: 'prod-1',
			tipoUbicacion: 'almacen',
			ubicacionId: 'alm-1',
		});

		expect(expectActionSuccess(result).data).toEqual({
			cantidad: 0,
			cantidadDisponible: 0,
		});
	});

	it('rechaza un producto que no pertenece al tenant', async () => {
		vi.mocked(prisma.producto.findFirst).mockResolvedValue(null as any);

		const result = await getStockParaAjusteAction({
			productoId: 'prod-ajeno',
			tipoUbicacion: 'almacen',
			ubicacionId: 'alm-1',
		});

		expect(expectActionFailure(result).error?.code).toBe('NOT_FOUND');
		expect(prisma.stockUbicacion.findUnique).not.toHaveBeenCalled();
	});
});
