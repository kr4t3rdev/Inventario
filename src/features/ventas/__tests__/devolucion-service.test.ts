/**
 * @description Tests del servicio transaccional de devoluciones (DNC-T3):
 * registro idempotente con stock/kardex/FIFO, nota de crédito con serie propia
 * y cascada financiera (CxC → saldo a favor / reembolso).
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('@/features/reportes-financieros/lib/temporal-money-snapshot-capture', () => ({
  captureCurrentMoneySnapshot: vi.fn().mockResolvedValue({ status: 'CREATED', snapshotId: 'snapshot-1' }),
}));
vi.mock('@/lib/services/stock-ubicacion-service', () => ({
	upsertStockUbicacion: vi.fn(),
}));
vi.mock('@/features/inventario/movimientos', () => ({
	registrarMovimiento: vi.fn(),
	getMovimientosDeOrigen: vi.fn().mockResolvedValue([]),
}));
vi.mock('@/lib/services/fifo-allocation', () => ({
	restaurarAllocacionesFifo: vi.fn().mockResolvedValue({
		restaurado: 2,
		costoTotal: 600,
		fuentes: [{ moneda: 'CUP', fecha: new Date('2026-01-01T00:00:00.000Z'), costo: 600, cantidad: 2 }],
	}),
	valorarCostoFifoFuentes: vi.fn().mockResolvedValue({
		montoFuncional: 600,
		monedaFuncional: 'CUP',
		cantidad: 2,
		fuentesSinTasa: [],
	}),
}));
vi.mock('@/features/contabilidad-formal/services/sale-return-posting-service', () => ({
	emitirDevolucionVenta: vi.fn().mockResolvedValue({ estado: 'OMITIDO' }),
}));
vi.mock('@/features/crm/services/cdp-reversion-service', () => ({ revertirCompraEnPerfil: vi.fn().mockResolvedValue(true) }));
vi.mock('@/features/lealtad/services/reversion-ledger', () => ({ revertirPuntosDeCompra: vi.fn().mockResolvedValue(2) }));
vi.mock('@/lib/services/audit-log-service', () => ({
	AuditLogService: { logStrict: vi.fn() },
}));
vi.mock('@/lib/services/anticipos-workflow', () => ({
	createAnticipoDevolucion: vi.fn().mockResolvedValue({ anticipoId: 'ant-1' }),
}));

const { mockTx } = vi.hoisted(() => {
	const mockTx = {
		$queryRaw: vi.fn(),
		$executeRaw: vi.fn(),
		venta: { findUnique: vi.fn() },
		devolucionVenta: {
			findFirst: vi.fn(),
			create: vi.fn(),
			update: vi.fn(),
			aggregate: vi.fn().mockResolvedValue({ _sum: { descuento: 0 } }),
		},
		devolucionVentaItem: { findMany: vi.fn(), create: vi.fn() },
		serieFacturacion: { findFirst: vi.fn(), create: vi.fn(), update: vi.fn(), upsert: vi.fn() },
		factura: { create: vi.fn() },
		cuentaPorCobrar: { findMany: vi.fn(), update: vi.fn() },
		turnoPuntoVenta: { findFirst: vi.fn() },
	};
	return { mockTx };
});

vi.mock('@/lib/prisma', () => ({
	prisma: {
		venta: { findUnique: vi.fn() },
		devolucionVenta: { findFirst: vi.fn() },
		$transaction: vi.fn((cb: (tx: unknown) => unknown) => cb(mockTx)),
	},
}));

import { prisma } from '@/lib/prisma';
import { captureCurrentMoneySnapshot } from '@/features/reportes-financieros/lib/temporal-money-snapshot-capture';
import { upsertStockUbicacion } from '@/lib/services/stock-ubicacion-service';
import { registrarMovimiento } from '@/features/inventario/movimientos';
import { restaurarAllocacionesFifo } from '@/lib/services/fifo-allocation';
import { createAnticipoDevolucion } from '@/lib/services/anticipos-workflow';
import { emitirDevolucionVenta } from '@/features/contabilidad-formal/services/sale-return-posting-service';
import { revertirCompraEnPerfil } from '@/features/crm/services/cdp-reversion-service';
import { revertirPuntosDeCompra } from '@/features/lealtad/services/reversion-ledger';
import { AuditLogService } from '@/lib/services/audit-log-service';
import { DevolucionVentaService } from '@/features/ventas/services/devolucion-venta-service';
import type { AuthenticatedUser } from '@/lib/auth-middleware';

const admin = {
	userId: 'u-1',
	role: 'admin',
	isActive: true,
	tenantId: 'tenant-1',
	tenantRole: 'manager',
	planFeatures: { 'ventas-pos': true, facturacion: true },
} as unknown as AuthenticatedUser;

const KEY = 'f47ac10b-58cc-4372-a567-0e02b2c3d479';

const ventaEntregada = {
	ventaId: 'v-1',
	tenantId: 'tenant-1',
	estado: 'FACTURADA',
	deletedAt: null,
	puntoDeVentaId: 'pv-1',
	clienteId: 'c-1',
	descuento: 0,
	total: 1500,
	factura: { idFactura: 'f-1', tasaCambio: 1 },
	items: [
		{
			id: 'vi-1',
			productoId: 'p-1',
			cantidad: 3,
			precioUnitario: 500,
			total: 1500,
			producto: { almacenId: 'alm-1', precioCosto: 300, tenantId: 'tenant-1' },
		},
	],
};

function preparar(opts: { cxcSaldo?: number; turnoAbierto?: boolean } = {}) {
	const { cxcSaldo = 0, turnoAbierto = false } = opts;
	vi.mocked(prisma.venta.findUnique).mockResolvedValue(ventaEntregada as never);
	vi.mocked(prisma.devolucionVenta.findFirst).mockReset().mockResolvedValue(null);
	mockTx.venta.findUnique.mockResolvedValue(ventaEntregada as never);
	mockTx.devolucionVenta.findFirst.mockResolvedValue(null);
	mockTx.devolucionVentaItem.findMany.mockResolvedValue([]);
	mockTx.devolucionVenta.create.mockImplementation(({ data }: { data: { ventaId: string; total: number; moneda: string } }) => Promise.resolve({
		devolucionId: 'dev-1', ventaId: data.ventaId, total: data.total, moneda: data.moneda,
		createdAt: new Date('2026-10-05T12:00:00.000Z'),
	}));
	mockTx.devolucionVenta.update.mockResolvedValue({ devolucionId: 'dev-1' });
	mockTx.serieFacturacion.findFirst.mockResolvedValue({
		serieId: 's-nc',
		prefijo: 'NC',
		consecutivo: 1,
	});
	mockTx.serieFacturacion.upsert.mockResolvedValue({ serieId: 's-nc', prefijo: 'NC' });
	mockTx.serieFacturacion.update.mockResolvedValue({ consecutivo: 2 });
	mockTx.factura.create.mockResolvedValue({ idFactura: 'nc-1' });
	mockTx.cuentaPorCobrar.findMany.mockResolvedValue(
		cxcSaldo > 0
			? [{ id: 'cxc-1', montoDeuda: cxcSaldo, montoPagado: 0, estado: 'PENDIENTE' }]
			: [],
	);
	mockTx.turnoPuntoVenta.findFirst.mockResolvedValue(
		turnoAbierto ? { id: 't-1', estado: 'ABIERTO' } : null,
	);
}

const inputBase = {
	ventaId: 'v-1',
	items: [{ ventaItemId: 'vi-1', cantidad: 2 }],
	motivo: 'Producto defectuoso',
	preferenciaFinanciera: 'SALDO_FAVOR' as const,
	idempotencyKey: KEY,
};

describe('DevolucionVentaService.registrar (DNC-T3)', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		vi.mocked(prisma.$transaction).mockReset();
		vi.mocked(prisma.$transaction).mockImplementation(
			((cb: (tx: unknown) => unknown) => cb(mockTx)) as never,
		);
	});

	it('recupera el comprobante ganador si choca la clave concurrente', async () => {
		preparar();
		vi.mocked(prisma.devolucionVenta.findFirst).mockResolvedValueOnce(null).mockResolvedValueOnce({
			devolucionId: 'dev-ganadora', ventaId: inputBase.ventaId, facturaNotaCreditoId: 'nc-ganadora',
			motivo: inputBase.motivo, items: inputBase.items, preferenciaFinancieraSolicitada: 'SALDO_FAVOR',
			total: 1000, montoAplicadoCxc: 700, montoSaldoFavor: 300, montoReembolsado: 0,
		} as never);
		vi.mocked(prisma.$transaction).mockRejectedValueOnce({ code: 'P2002' });

		await expect(DevolucionVentaService.registrar({ input: inputBase, user: admin })).resolves.toEqual({
			devolucionId: 'dev-ganadora', notaCreditoId: 'nc-ganadora',
			total: 1000, aplicadoCxc: 700, saldoFavor: 300, reembolso: 0, repetida: true,
		});
		expect(prisma.$transaction).toHaveBeenCalledTimes(1);
		expect(mockTx.devolucionVenta.create).not.toHaveBeenCalled();
		expect(captureCurrentMoneySnapshot).not.toHaveBeenCalled();
	});

	it('no oculta una unicidad ajena si no existe un comprobante ganador', async () => {
		preparar();
		const error = { code: 'P2002' };
		vi.mocked(prisma.$transaction).mockRejectedValueOnce(error);
		await expect(DevolucionVentaService.registrar({ input: inputBase, user: admin })).rejects.toBe(error);
	});

	it('reintenta un conflicto transaccional antes de registrar la devolución', async () => {
		preparar();
		vi.mocked(prisma.$transaction).mockRejectedValueOnce({ code: 'P2034' });
		const resultado = await DevolucionVentaService.registrar({ input: inputBase, user: admin });
		expect(resultado.devolucionId).toBe('dev-1');
		expect(prisma.$transaction).toHaveBeenCalledTimes(2);
		expect(mockTx.devolucionVenta.create).toHaveBeenCalledTimes(1);
	});

	it('reintenta un deadlock transaccional', async () => {
		preparar();
		vi.mocked(prisma.$transaction).mockRejectedValueOnce({ code: '40P01' });
		await DevolucionVentaService.registrar({ input: inputBase, user: admin });
		expect(prisma.$transaction).toHaveBeenCalledTimes(2);
	});

	it('reintenta el deadlock de PostgreSQL envuelto por Prisma 7 en P2010', async () => {
		preparar();
		vi.mocked(prisma.$transaction).mockRejectedValueOnce({ code: 'P2010', meta: { code: '40P01' } });
		await expect(DevolucionVentaService.registrar({ input: inputBase, user: admin }))
			.resolves.toMatchObject({ devolucionId: 'dev-1' });
		expect(prisma.$transaction).toHaveBeenCalledTimes(2);
		expect(mockTx.devolucionVenta.create).toHaveBeenCalledTimes(1);
	});

	it('limita los reintentos y propaga el último conflicto', async () => {
		preparar();
		const conflicto = { code: 'P2034' };
		vi.mocked(prisma.$transaction).mockRejectedValueOnce(conflicto)
			.mockRejectedValueOnce(conflicto).mockRejectedValueOnce(conflicto);
		await expect(DevolucionVentaService.registrar({ input: inputBase, user: admin }))
			.rejects.toBe(conflicto);
		expect(prisma.$transaction).toHaveBeenCalledTimes(3);
	});

	it('no reintenta errores de negocio', async () => {
		preparar();
		const error = { code: 'CANTIDAD_EXCEDIDA' };
		vi.mocked(prisma.$transaction).mockRejectedValueOnce(error);
		await expect(DevolucionVentaService.registrar({ input: inputBase, user: admin }))
			.rejects.toBe(error);
		expect(prisma.$transaction).toHaveBeenCalledTimes(1);
	});

	it('registra devolución parcial con NC y saldo a favor (sin CxC)', async () => {
		preparar({ cxcSaldo: 0 });
		const r = await DevolucionVentaService.registrar({ input: inputBase, user: admin });

		expect(r.devolucionId).toBe('dev-1');
    expect(captureCurrentMoneySnapshot).toHaveBeenCalledExactlyOnceWith(mockTx, expect.objectContaining({
      kind: 'RETURN', id: 'dev-1', saleId: 'v-1', documentEffectiveAt: new Date('2026-10-05T12:00:00.000Z'),
      currency: 'CUP', scale: 2, totalMinor: '1000', taxMinor: null, transportMinor: null,
    }));
		expect(upsertStockUbicacion).toHaveBeenCalledWith(
			expect.anything(),
			expect.objectContaining({
				ubicacionId: 'pv-1',
				tipoUbicacion: 'punto_venta',
				delta: 2,
			}),
		);
		expect(registrarMovimiento).toHaveBeenCalledWith(
			expect.anything(),
			expect.objectContaining({
				tipoOrigen: 'VENTA',
				origenId: 'dev-1',
				cantidad: 2,
				costoUnitario: 300,
			}),
		);
		expect(restaurarAllocacionesFifo).toHaveBeenCalledWith(
			expect.anything(),
			expect.objectContaining({ ventaItemId: 'vi-1', cantidad: 2 }),
		);
		expect(mockTx.factura.create).toHaveBeenCalledWith(
			expect.objectContaining({
				data: expect.objectContaining({
					tipoDocumento: 'NOTA_CREDITO',
					numeroFactura: 'NC-000001',
					tasaCambio: 1,
					estado: 'PAGADA',
				}),
			}),
		);
		expect(createAnticipoDevolucion).toHaveBeenCalledWith(
			expect.anything(),
			expect.objectContaining({ monto: 1000, clienteId: 'c-1', facturaId: 'nc-1' }),
		);
		expect(emitirDevolucionVenta).toHaveBeenCalledWith(
			mockTx,
			{ tenantId: 'tenant-1', userId: 'u-1' },
			expect.objectContaining({
				devolucionId: 'dev-1',
				monto: 1000,
				moneda: 'CUP',
				montoAplicadoCxc: 0,
				montoSaldoFavor: 1000,
				montoReembolsado: 0,
				costoFifo: 600,
			}),
		);
		// El costo FIFO repuesto queda persistido en moneda funcional para que
		// el replay reconstruya el mismo asiento.
		expect(mockTx.devolucionVenta.update).toHaveBeenCalledWith(
			expect.objectContaining({
				data: expect.objectContaining({ costoFifoFuncional: 600 }),
			}),
		);
		expect(revertirPuntosDeCompra).toHaveBeenCalledExactlyOnceWith(mockTx, {
			tenantId: 'tenant-1', ventaId: 'v-1', origen: 'DEVOLUCION', devolucionId: 'dev-1',
		}, true);
		expect(vi.mocked(revertirPuntosDeCompra).mock.invocationCallOrder[0]).toBeGreaterThan(vi.mocked(emitirDevolucionVenta).mock.invocationCallOrder[0]);
		expect(vi.mocked(revertirPuntosDeCompra).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(AuditLogService.logStrict).mock.invocationCallOrder[0]);
		expect(AuditLogService.logStrict).toHaveBeenCalled();
	});

	it('replay por idempotencyKey devuelve la existente sin efectos', async () => {
		preparar();
		vi.mocked(prisma.devolucionVenta.findFirst).mockResolvedValue({
			devolucionId: 'dev-previa',
			ventaId: 'v-1',
			motivo: inputBase.motivo,
			items: inputBase.items,
			preferenciaFinancieraSolicitada: null,
			montoSaldoFavor: 1000, montoReembolsado: 0,
		} as never);
		const r = await DevolucionVentaService.registrar({
			input: { ...inputBase, items: [
				{ ventaItemId: 'vi-1', cantidad: 1 }, { ventaItemId: 'vi-1', cantidad: 1 },
			] },
			user: admin,
		});
		expect(r.devolucionId).toBe('dev-previa');
		expect(mockTx.devolucionVenta.create).not.toHaveBeenCalled();
		expect(revertirPuntosDeCompra).not.toHaveBeenCalled();
		expect(revertirCompraEnPerfil).not.toHaveBeenCalled();
	});

	it('aborta la transacción si no puede registrar el ajuste histórico', async () => {
		preparar();
		vi.mocked(revertirPuntosDeCompra).mockRejectedValueOnce(new Error('ledger indisponible'));
		await expect(DevolucionVentaService.registrar({ input: inputBase, user: admin })).rejects.toThrow('ledger indisponible');
		expect(AuditLogService.logStrict).not.toHaveBeenCalled();
	});

	it('ajusta CDP aunque no se hubieran acreditado puntos y aborta en fallo CDP', async () => {
		preparar();
		vi.mocked(revertirPuntosDeCompra).mockResolvedValueOnce(0);
		vi.mocked(revertirCompraEnPerfil).mockRejectedValueOnce(new Error('CDP indisponible'));
		await expect(DevolucionVentaService.registrar({ input: inputBase, user: admin })).rejects.toThrow('CDP indisponible');
		expect(revertirCompraEnPerfil).toHaveBeenCalledExactlyOnceWith(mockTx, {
			tenantId: 'tenant-1', ventaId: 'v-1', origen: 'DEVOLUCION', devolucionId: 'dev-1',
		});
		expect(AuditLogService.logStrict).not.toHaveBeenCalled();
	});

	it.each([
		{ items: [{ ventaItemId: 'vi-1', cantidad: 1 }] },
		{ motivo: 'Otra descripción' },
		{ preferenciaFinanciera: 'REEMBOLSO_EFECTIVO' as const },
	])('rechaza la misma clave con otra intención: %o', async (cambio) => {
		preparar();
		vi.mocked(prisma.devolucionVenta.findFirst).mockResolvedValue({
			devolucionId: 'dev-previa', ventaId: inputBase.ventaId,
			motivo: inputBase.motivo, items: inputBase.items,
			preferenciaFinancieraSolicitada: inputBase.preferenciaFinanciera,
		} as never);
		await expect(DevolucionVentaService.registrar({
			input: { ...inputBase, ...cambio }, user: admin,
		})).rejects.toMatchObject({ code: 'IDEMPOTENCIA_CONFLICTO' });
		expect(prisma.$transaction).not.toHaveBeenCalled();
	});

	it('no presume la preferencia anterior si toda la devolución histórica se aplicó a CxC', async () => {
		preparar();
		vi.mocked(prisma.devolucionVenta.findFirst).mockResolvedValue({
			devolucionId: 'dev-previa', ventaId: inputBase.ventaId,
			motivo: inputBase.motivo, items: inputBase.items,
			preferenciaFinancieraSolicitada: null, montoSaldoFavor: 0, montoReembolsado: 0,
		} as never);
		await expect(DevolucionVentaService.registrar({
			input: inputBase, user: admin,
		})).rejects.toMatchObject({ code: 'IDEMPOTENCIA_CONFLICTO' });
		expect(prisma.$transaction).not.toHaveBeenCalled();
	});

	it('rechaza venta de otro tenant', async () => {
		preparar();
		vi.mocked(prisma.venta.findUnique).mockResolvedValue(null);
		await expect(
			DevolucionVentaService.registrar({ input: inputBase, user: admin }),
		).rejects.toMatchObject({ code: 'NOT_FOUND' });
	});

	it('rechaza venta anulada', async () => {
		preparar();
		vi.mocked(prisma.venta.findUnique).mockResolvedValue({
			...ventaEntregada,
			deletedAt: new Date(),
			estado: 'ANULADA',
		} as never);
		await expect(
			DevolucionVentaService.registrar({ input: inputBase, user: admin }),
		).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
	});

	it('rechaza devolución sobre un PEDIDO (sin mercancía entregada)', async () => {
		preparar();
		vi.mocked(prisma.venta.findUnique).mockResolvedValue({
			...ventaEntregada,
			estado: 'PEDIDO',
		} as never);
		await expect(
			DevolucionVentaService.registrar({ input: inputBase, user: admin }),
		).rejects.toMatchObject({ code: 'DEVOLUCION_NO_APLICA' });
	});

	it('rechaza cantidad superior a la disponible', async () => {
		preparar();
		await expect(
			DevolucionVentaService.registrar({
				input: { ...inputBase, items: [{ ventaItemId: 'vi-1', cantidad: 5 }] },
				user: admin,
			}),
		).rejects.toMatchObject({ code: 'CANTIDAD_EXCEDIDA' });
	});

	it('rechaza replay de la clave usada en otra venta (IDEMPOTENCIA_CONFLICTO)', async () => {
		preparar();
		vi.mocked(prisma.devolucionVenta.findFirst).mockResolvedValue({
			devolucionId: 'dev-previa',
			ventaId: 'v-otra',
		} as never);
		await expect(
			DevolucionVentaService.registrar({ input: inputBase, user: admin }),
		).rejects.toMatchObject({ code: 'IDEMPOTENCIA_CONFLICTO' });
	});

	it('venta sin cliente con excedente → guía a reembolso (CLIENTE_REQUERIDO)', async () => {
		preparar();
		vi.mocked(prisma.venta.findUnique).mockResolvedValue({
			...ventaEntregada,
			clienteId: null,
			factura: null,
		} as never);
		mockTx.venta.findUnique.mockResolvedValue({
			...ventaEntregada,
			clienteId: null,
			factura: null,
		} as never);
		await expect(
			DevolucionVentaService.registrar({ input: inputBase, user: admin }),
		).rejects.toMatchObject({ code: 'CLIENTE_REQUERIDO' });
	});

	it('aplica la cascada en orden a varias CxC de la venta', async () => {
		preparar({ cxcSaldo: 0 });
		mockTx.cuentaPorCobrar.findMany.mockResolvedValue([
			{ id: 'cxc-1', montoDeuda: 300, montoPagado: 0 },
			{ id: 'cxc-2', montoDeuda: 500, montoPagado: 400 },
		]);
		const r = await DevolucionVentaService.registrar({ input: inputBase, user: admin });
		// total 1000: cubre 300 (PAGADA) + 100 (PAGADA, saldo 100) → excedente 600 a saldo
		expect(mockTx.cuentaPorCobrar.update).toHaveBeenCalledWith(
			expect.objectContaining({
				where: { id: 'cxc-1' },
				data: expect.objectContaining({ montoPagado: 300, estado: 'PAGADA' }),
			}),
		);
		expect(mockTx.cuentaPorCobrar.update).toHaveBeenCalledWith(
			expect.objectContaining({
				where: { id: 'cxc-2' },
				data: expect.objectContaining({ montoPagado: 500, estado: 'PAGADA' }),
			}),
		);
		expect(r.aplicadoCxc).toBe(400);
		expect(r.saldoFavor).toBe(600);
	});

	it('reduce la CxC primero cuando hay saldo pendiente', async () => {
		preparar({ cxcSaldo: 1500 });
		const r = await DevolucionVentaService.registrar({ input: inputBase, user: admin });
		expect(mockTx.cuentaPorCobrar.update).toHaveBeenCalledWith(
			expect.objectContaining({
				where: { id: 'cxc-1' },
				data: expect.objectContaining({ montoPagado: 1000, estado: 'PARCIAL' }),
			}),
		);
		expect(r.aplicadoCxc).toBe(1000);
		expect(r.saldoFavor).toBe(0);
		expect(createAnticipoDevolucion).not.toHaveBeenCalled();
	});

	it('sin feature facturacion registra sin nota de crédito', async () => {
		preparar();
		const userPlanBasico = {
			...admin,
			role: 'user',
			tenantRole: 'manager',
			planFeatures: { 'ventas-pos': true },
		} as unknown as AuthenticatedUser;
		const r = await DevolucionVentaService.registrar({ input: inputBase, user: userPlanBasico });
		expect(r.notaCreditoId).toBeNull();
		expect(revertirPuntosDeCompra).toHaveBeenCalledExactlyOnceWith(mockTx, { tenantId: 'tenant-1', ventaId: 'v-1', origen: 'DEVOLUCION', devolucionId: 'dev-1' }, false);
		expect(mockTx.factura.create).not.toHaveBeenCalled();
		// El resto de efectos sí se aplican
		expect(upsertStockUbicacion).toHaveBeenCalled();
	});

	it('sin permiso ventas.devolucion.registrar → FORBIDDEN', async () => {
		preparar();
		const dependiente = {
			...admin,
			role: 'user',
			tenantRole: 'dependiente',
			planFeatures: { 'ventas-pos': true, facturacion: true },
		} as unknown as AuthenticatedUser;
		await expect(
			DevolucionVentaService.registrar({ input: inputBase, user: dependiente }),
		).rejects.toMatchObject({ code: 'FORBIDDEN' });
	});

	it('reembolso en efectivo con turno abierto ligado', async () => {
		preparar({ turnoAbierto: true });
		const r = await DevolucionVentaService.registrar({
			input: { ...inputBase, preferenciaFinanciera: 'REEMBOLSO_EFECTIVO' },
			user: admin,
		});
		expect(r.reembolso).toBe(1000);
		expect(mockTx.devolucionVenta.update).toHaveBeenCalledWith(
			expect.objectContaining({
				data: expect.objectContaining({ turnoReembolsoId: 't-1', montoReembolsado: 1000 }),
			}),
		);
	});

	it('reembolso sin turno abierto → REEMBOLSO_SIN_TURNO', async () => {
		preparar({ turnoAbierto: false });
		await expect(
			DevolucionVentaService.registrar({
				input: { ...inputBase, preferenciaFinanciera: 'REEMBOLSO_EFECTIVO' },
				user: admin,
			}),
		).rejects.toMatchObject({ code: 'REEMBOLSO_SIN_TURNO' });
	});
});
