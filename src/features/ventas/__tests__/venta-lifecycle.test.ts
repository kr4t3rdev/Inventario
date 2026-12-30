/**
 * @description Tests del ciclo de vida del pedido de venta (PVE-T2):
 * entregarVenta (PEDIDO → ENTREGADA), facturarVenta (ENTREGADA → FACTURADA)
 * y anularVentaPorEstado (cualquier estado → ANULADA con efectos según origen).
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('@/lib/services/stock-ubicacion-service', () => ({
	upsertStockUbicacion: vi.fn(),
}));
vi.mock('@/features/inventario/movimientos', () => ({
	registrarMovimiento: vi.fn(),
	revertirMovimientosDeOrigen: vi.fn().mockResolvedValue([{ id: 'm1' }]),
	getMovimientosDeOrigen: vi.fn().mockResolvedValue([{ id: 'm1', productoId: 'prod-1', cantidad: -2, costoUnitario: 300, costoTotal: -600, tipoUbicacion: 'punto_venta', ubicacionId: 'pv-1', secuencia: 'ITEM-0' }]),
}));
vi.mock('@/lib/services/fifo-allocation', () => ({
	allocateFifoForSale: vi.fn(),
	getCostoFifoVentaValorado: vi.fn(),
}));
vi.mock('@/features/contabilidad-formal/services/reversal-service', () => ({
	reverseFormalEntries: vi.fn().mockResolvedValue([]),
}));
vi.mock('@/features/crm/services/cdp-reversion-service', () => ({ revertirCompraEnPerfil: vi.fn().mockResolvedValue(true) }));
vi.mock('@/features/lealtad/services/reversion-ledger', () => ({ revertirPuntosDeCompra: vi.fn().mockResolvedValue(10) }));
vi.mock('@/lib/services/audit-log-service', () => ({
	AuditLogService: { logStrict: vi.fn() },
}));
vi.mock('@/features/ventas/services/facturacion-workflow', () => ({
	applyFacturacionCobroWorkflow: vi.fn(),
}));
vi.mock('@/features/crm/services/cdp-perfil-service', () => ({ registrarCompraEnPerfil: vi.fn().mockResolvedValue(true) }));
vi.mock('@/features/ventas/services/lealtad-integration', () => ({
  acumularPuntosPorCompraTx: vi.fn().mockResolvedValue({ puntos: 10, motivo: 'OK' }),
}));
vi.mock('@/features/turnos-pos', () => ({
	getOrCreateTurnoActivo: vi.fn().mockResolvedValue({
		success: true,
		data: { turnoId: 't-9' },
	}),
}));

const { mockTx } = vi.hoisted(() => {
	const mockTx = {
		turnoPuntoVenta: { findFirst: vi.fn().mockResolvedValue({ id: "turno-1", puntoDeVentaId: "pv-1", estado: "ABIERTO" }) },
		$queryRaw: vi.fn(),
		$executeRaw: vi.fn(),
		venta: {
			findUnique: vi.fn(),
			findFirst: vi.fn(),
			updateMany: vi.fn().mockResolvedValue({ count: 1 }),
			update: vi.fn(),
		},
		temporalOrderMoneyEvidence: { findFirst: vi.fn().mockResolvedValue(null) },
		cliente: { findFirst: vi.fn() },
		producto: { findUnique: vi.fn() },
		puntoDeVenta: { findFirst: vi.fn().mockResolvedValue({ pvId: 'pv-1' }) },
		stockUbicacion: { findUnique: vi.fn() },
		serieFacturacion: {
			findFirst: vi.fn(),
			create: vi.fn(),
			update: vi.fn(),
		},
		factura: { create: vi.fn(), update: vi.fn() },
		cuentaPorCobrar: { findMany: vi.fn(), updateMany: vi.fn() },
		cuentaBancaria: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
		reconciliacionVenta: { deleteMany: vi.fn() },
		evidenciaReversoBancario: { createMany: vi.fn() },
		purchaseAllocation: { deleteMany: vi.fn() },
		devolucionVenta: { count: vi.fn().mockResolvedValue(0) },
		oferta: {
			findFirst: vi.fn(),
			updateMany: vi.fn().mockResolvedValue({ count: 1 }),
		},
	};
	return { mockTx };
});

vi.mock('@/lib/prisma', () => ({
	prisma: {
		venta: { findUnique: vi.fn() },
		$transaction: vi.fn((cb: (tx: unknown) => unknown) => cb(mockTx)),
	},
}));

import { prisma } from '@/lib/prisma';
import { upsertStockUbicacion } from '@/lib/services/stock-ubicacion-service';
import {
	registrarMovimiento,
	revertirMovimientosDeOrigen,
} from '@/features/inventario/movimientos';
import { allocateFifoForSale } from '@/lib/services/fifo-allocation';
import { reverseFormalEntries } from '@/features/contabilidad-formal/services/reversal-service';
import { applyFacturacionCobroWorkflow } from '@/features/ventas/services/facturacion-workflow';
import { getOrCreateTurnoActivo } from '@/features/turnos-pos';
import { ActionError } from '@/lib/server-actions';
import { revertirCompraEnPerfil } from '@/features/crm/services/cdp-reversion-service';
import { revertirPuntosDeCompra } from '@/features/lealtad/services/reversion-ledger';
import { AuditLogService } from '@/lib/services/audit-log-service';
import { acumularPuntosPorCompraTx } from '@/features/ventas/services/lealtad-integration';
import { registrarCompraEnPerfil } from '@/features/crm/services/cdp-perfil-service';
import { VentaLifecycleService } from '@/features/ventas/services/venta-lifecycle-service';
import type { AuthenticatedUser } from '@/lib/auth-middleware';

const svc = VentaLifecycleService;

const adminUser: AuthenticatedUser = {
	userId: 'user-1',
	name: 'Admin',
	email: 'admin@test.com',
	role: 'admin',
	planFeatures: { 'cuentas-cobrar': true },
	isActive: true,
	tenantId: 'tenant-1',
	tenantRole: 'manager',
} as AuthenticatedUser;

const ventaPedido = {
	ventaId: 'venta-1',
	tenantId: 'tenant-1',
	estado: 'PEDIDO',
	puntoDeVentaId: 'pv-1',
	clienteId: 'cliente-1' as string | null,
	deletedAt: null,
	total: 1000,
	descuento: 0,
	turnoId: 't-0',
	ofertaId: null as string | null,
	factura: null as { idFactura: string; tenantId: string } | null,
	reconciliaciones: [] as Array<{ reconciliacionId: string; cuentaId: string; moneda: string; monto: number }>,
	turno: { estado: 'ABIERTO', arqueos: [] as Array<{ id: string }> },
	items: [
		{
			id: 'item-1',
			productoId: 'prod-1',
			cantidad: 2,
			precioUnitario: 500,
			total: 1000,
			producto: {
				id: 'prod-1',
				tenantId: 'tenant-1',
				almacenId: 'alm-1',
				precioCosto: 300,
			},
		},
	],
};

function mirarVenta(v: typeof ventaPedido) {
	vi.mocked(prisma.venta.findUnique).mockResolvedValue(v as never);
	mockTx.venta.findUnique.mockResolvedValue(v as never);
}

beforeEach(() => {
	vi.clearAllMocks();
	mockTx.venta.updateMany.mockResolvedValue({ count: 1 });
	mockTx.devolucionVenta.count.mockResolvedValue(0);
	mockTx.serieFacturacion.findFirst.mockResolvedValue({
		serieId: 'serie-1',
		prefijo: 'FV',
		consecutivo: 8,
	});
	mockTx.serieFacturacion.update.mockResolvedValue({
		serieId: 'serie-1',
		consecutivo: 9,
	});
	mockTx.factura.create.mockResolvedValue({ idFactura: 'fac-1' });
	// Cliente sin tope por defecto: los tests del tope lo sobreescriben (C-2).
	mockTx.cliente.findFirst.mockResolvedValue({ limiteCredito: null });
	mockTx.stockUbicacion.findUnique.mockResolvedValue({ cantidadDisponible: 10 });
	mockTx.producto.findUnique.mockResolvedValue(ventaPedido.items[0].producto);
	mockTx.cuentaPorCobrar.findMany.mockResolvedValue([]);
	// La oferta no tiene otra venta viva vinculada por defecto: la anulación
	// puede devolverla a ACEPTADA (limbo de ofertas).
	mockTx.oferta.findFirst.mockResolvedValue({
		estado: 'ACEPTADA',
		venta: null,
	});
});

describe('entregarVenta (PEDIDO → ENTREGADA)', () => {
	it('reclama el estado, descuenta stock, registra kardex y aplica FIFO', async () => {
		mirarVenta(ventaPedido);
		await svc.entregarVenta({ ventaId: 'venta-1', user: adminUser });

		// El pedido de esta fixture es anterior a la evidencia documental.
		expect(mockTx.temporalOrderMoneyEvidence.findFirst).toHaveBeenCalledWith({
			where: { tenantId: 'tenant-1', orderId: 'venta-1' }, orderBy: { revision: 'desc' },
		});

		expect(mockTx.venta.updateMany).toHaveBeenCalledWith(
			expect.objectContaining({
				where: expect.objectContaining({
					ventaId: 'venta-1',
					tenantId: 'tenant-1',
					estado: 'PEDIDO',
				}),
				data: expect.objectContaining({ estado: 'ENTREGADA' }),
			}),
		);
		expect(upsertStockUbicacion).toHaveBeenCalledWith(
			expect.anything(),
			expect.objectContaining({
				productoId: 'prod-1',
				tipoUbicacion: 'punto_venta',
				ubicacionId: 'pv-1',
				delta: -2,
			}),
		);
		expect(registrarMovimiento).toHaveBeenCalledWith(
			expect.anything(),
			expect.objectContaining({
				tipoOrigen: 'VENTA',
				origenId: 'venta-1',
				cantidad: -2,
				costoUnitario: 300,
			}),
		);
		expect(allocateFifoForSale).toHaveBeenCalledWith(expect.anything(), 'tenant-1', 'venta-1');
	});

  it('la entrega confirmada otorga una sola vez en la transacción de stock', async () => {
    mirarVenta(ventaPedido);
    await svc.entregarVenta({ ventaId: 'venta-1', user: adminUser });
    expect(acumularPuntosPorCompraTx).toHaveBeenCalledExactlyOnceWith(mockTx, {
      tenantId: 'tenant-1', clienteId: 'cliente-1', ventaId: 'venta-1',
    });
    expect(mockTx.venta.updateMany.mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(acumularPuntosPorCompraTx).mock.invocationCallOrder[0]);
    expect(mockTx.venta.findUnique).toHaveBeenCalledWith({ where: { ventaId: 'venta-1', tenantId: 'tenant-1' }, select: { clienteId: true } });
  });

  it('entrega CDP sin lealtad y habilita marcador de pedidos históricos', async () => {
    mirarVenta(ventaPedido);
    const user = { ...adminUser, role: 'regularUser', planFeatures: { 'ventas-pedidos': true, 'crm-cdp': true },
      permissions: new Set(['ventas.pedido.gestionar']) } as AuthenticatedUser;
    await svc.entregarVenta({ ventaId: 'venta-1', user });
    expect(registrarCompraEnPerfil).toHaveBeenCalledExactlyOnceWith(mockTx, { tenantId: 'tenant-1', clienteId: 'cliente-1', ventaId: 'venta-1' });
    expect(mockTx.venta.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ cdpCompraProcesada: false }) }));
    expect(acumularPuntosPorCompraTx).not.toHaveBeenCalled();
  });

  it('si falla el ledger no confirma entrega ni registra el audit de éxito', async () => {
    mirarVenta(ventaPedido);
    vi.mocked(acumularPuntosPorCompraTx).mockRejectedValueOnce(new Error('fallo de puntos'));
    await expect(svc.entregarVenta({ ventaId: 'venta-1', user: adminUser })).rejects.toThrow('fallo de puntos');
    expect(AuditLogService.logStrict).not.toHaveBeenCalled();
  });

  it('no otorga puntos en una entrega sin cliente', async () => {
    mirarVenta({ ...ventaPedido, clienteId: null });
    await svc.entregarVenta({ ventaId: 'venta-1', user: adminUser });
    expect(acumularPuntosPorCompraTx).not.toHaveBeenCalled();
  });

  it('no otorga puntos con la prestación desactivada', async () => {
    mirarVenta(ventaPedido);
    const user = { ...adminUser, role: 'regularUser', planFeatures: { 'ventas-pedidos': true },
      permissions: new Set(['ventas.pedido.gestionar']) } as AuthenticatedUser;
    await svc.entregarVenta({ ventaId: 'venta-1', user });
    expect(acumularPuntosPorCompraTx).not.toHaveBeenCalled();
  });

	it('rechaza una doble entrega (estado ya avanzó) sin efectos', async () => {
		mirarVenta({ ...ventaPedido, estado: 'ENTREGADA' });
		mockTx.venta.findUnique.mockResolvedValue({ ...ventaPedido, estado: 'ENTREGADA' } as never);

		await expect(
			svc.entregarVenta({ ventaId: 'venta-1', user: adminUser }),
		).rejects.toThrow(ActionError);
		expect(upsertStockUbicacion).not.toHaveBeenCalled();
		expect(allocateFifoForSale).not.toHaveBeenCalled();
    expect(acumularPuntosPorCompraTx).not.toHaveBeenCalled();
	});

	it('rechaza la entrega si el stock ya no alcanza, sin efectos', async () => {
		mirarVenta(ventaPedido);
		mockTx.stockUbicacion.findUnique.mockResolvedValue({ cantidadDisponible: 1 });

		await expect(
			svc.entregarVenta({ ventaId: 'venta-1', user: adminUser }),
		).rejects.toMatchObject({ code: 'STOCK_INSUFICIENTE' });
		expect(upsertStockUbicacion).not.toHaveBeenCalled();
		expect(allocateFifoForSale).not.toHaveBeenCalled();
    expect(acumularPuntosPorCompraTx).not.toHaveBeenCalled();
	});

	it('exige venta del tenant', async () => {
		vi.mocked(prisma.venta.findUnique).mockResolvedValue(null);
		await expect(
			svc.entregarVenta({ ventaId: 'venta-x', user: adminUser }),
		).rejects.toMatchObject({ code: 'NOT_FOUND' });
	});

	it('exige la feature ventas-pedidos a no-admin', async () => {
		mirarVenta(ventaPedido);
		const userSinPlan = {
			...adminUser,
			role: 'regularUser',
			tenantRole: 'manager',
			planFeatures: {},
		} as unknown as AuthenticatedUser;
		await expect(
			svc.entregarVenta({ ventaId: 'venta-1', user: userSinPlan }),
		).rejects.toMatchObject({ code: 'FEATURE_NOT_AVAILABLE' });
	});
});

describe('facturarVenta (ENTREGADA → FACTURADA)', () => {
	const ventaEntregada = { ...ventaPedido, estado: 'ENTREGADA' };

	it('crea la factura con serie, reclama el estado y persiste el cobro', async () => {
		mirarVenta(ventaEntregada);
		await svc.facturarVenta({
			ventaId: 'venta-1',
			input: { metodoPago: 'EFECTIVO', montoEfectivo: 1000 },
			user: adminUser,
		});

		expect(mockTx.venta.updateMany).toHaveBeenCalledWith(
			expect.objectContaining({
				where: expect.objectContaining({ ventaId: 'venta-1', estado: 'ENTREGADA' }),
				data: expect.objectContaining({ estado: 'FACTURADA', metodoPago: 'EFECTIVO' }),
			}),
		);
    expect(acumularPuntosPorCompraTx).not.toHaveBeenCalled(); // ya se otorgó al entregar
    expect(registrarCompraEnPerfil).not.toHaveBeenCalled();
		expect(mockTx.factura.create).toHaveBeenCalledWith(
			expect.objectContaining({
				data: expect.objectContaining({
					tipoDocumento: 'FACTURA',
					numeroFactura: 'FV-000008',
					ventaId: 'venta-1',
					clienteId: 'cliente-1',
					estado: 'PENDIENTE',
				}),
			}),
		);
	});

	it('aplica el workflow de cobro cuando hay vencimiento', async () => {
		mirarVenta(ventaEntregada);
		await svc.facturarVenta({
			ventaId: 'venta-1',
			input: {
				metodoPago: 'CREDITO',
				tipoVencimiento: 'plazo',
			},
			user: adminUser,
		});
		expect(applyFacturacionCobroWorkflow).toHaveBeenCalledWith(
			expect.anything(),
			expect.objectContaining({ ventaId: 'venta-1', facturaId: 'fac-1' }),
		);
	});

	it('blocks new invoice receivable creation when the plan lacks CxC', async () => {
		const basicUser = {
			...adminUser,
			role: 'regularUser',
			planFeatures: {
				'ventas-pedidos': true,
				facturacion: true,
				'ventas-factura': true,
				'cuentas-cobrar': false,
			},
		} as AuthenticatedUser;

		await expect(svc.facturarVenta({
			ventaId: 'venta-1',
			input: { metodoPago: 'CREDITO', tipoVencimiento: 'plazo' },
			user: basicUser,
		})).rejects.toMatchObject({ code: 'FEATURE_NOT_AVAILABLE' });
		expect(prisma.$transaction).not.toHaveBeenCalled();
	});

	it('rechaza facturar un pedido que aún no se entregó', async () => {
		mirarVenta(ventaPedido);
		mockTx.venta.findUnique.mockResolvedValue(ventaPedido as never);
		await expect(
			svc.facturarVenta({
				ventaId: 'venta-1',
				input: { metodoPago: 'EFECTIVO', montoEfectivo: 1000 },
				user: adminUser,
			}),
		).rejects.toMatchObject({ code: 'ESTADO_INVALIDO' });
		expect(mockTx.factura.create).not.toHaveBeenCalled();
	});

	it('rechaza facturar una venta sin cliente', async () => {
		mirarVenta({ ...ventaEntregada, clienteId: null });
		await expect(
			svc.facturarVenta({
				ventaId: 'venta-1',
				input: { metodoPago: 'EFECTIVO' },
				user: adminUser,
			}),
		).rejects.toMatchObject({ code: 'CLIENTE_REQUERIDO' });
	});

	it('amarra el cobro al turno activo cuando el turno original está cerrado', async () => {
		mirarVenta({
			...ventaEntregada,
			turnoId: 't-0',
			turno: { estado: 'CERRADO', arqueos: [] },
		});
		await svc.facturarVenta({
			ventaId: 'venta-1',
			input: { metodoPago: 'EFECTIVO', montoEfectivo: 1000 },
			user: adminUser,
		});
		expect(mockTx.venta.updateMany).toHaveBeenCalledWith(
			expect.objectContaining({
				data: expect.objectContaining({ turnoId: 't-9', estado: 'FACTURADA' }),
			}),
		);
	});

	it('rechaza cobro cuando no existe turno abierto del POS', async () => {
		mirarVenta({
			...ventaEntregada,
			turnoId: 't-0',
			turno: { estado: 'CERRADO', arqueos: [] },
		});
		vi.mocked(getOrCreateTurnoActivo).mockResolvedValueOnce({
			success: false,
			error: { message: 'NO_TURNO_ACTIVO' },
		} as never);
		await expect(svc.facturarVenta({
			ventaId: 'venta-1',
			input: { metodoPago: 'EFECTIVO', montoEfectivo: 1000 },
			user: adminUser,
		})).rejects.toMatchObject({ code: 'NO_TURNO_ACTIVO' });
		expect(mockTx.venta.updateMany).not.toHaveBeenCalled();
	});

	it('exige que el desglose MIXTO sume exactamente el total de la venta', async () => {
		mirarVenta(ventaEntregada);
		await expect(
			svc.facturarVenta({
				ventaId: 'venta-1',
				input: { metodoPago: 'MIXTO', montoEfectivo: 600, montoTarjeta: 300 },
				user: adminUser,
			}),
		).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
		expect(mockTx.factura.create).not.toHaveBeenCalled();
	});
});

describe('anularVentaPorEstado', () => {
	it('anula los asientos formales de la venta con su contraasiento', async () => {
		mirarVenta({
			...ventaPedido,
			estado: 'FACTURADA',
			factura: { idFactura: 'fac-1', tenantId: 'tenant-1' },
			reconciliaciones: [
				{ reconciliacionId: 'rec-1', cuentaId: 'cuenta-1', moneda: 'CUP', monto: 1000 },
			],
		});

		await svc.anularVentaPorEstado({ ventaId: 'venta-1', motivo: null, user: adminUser });

		expect(reverseFormalEntries).toHaveBeenCalledWith(
			expect.anything(),
			{ tenantId: 'tenant-1', userId: 'user-1' },
			[
				{ tipo: 'factura', id: 'fac-1' },
				{ tipo: 'venta_costo', id: 'venta-1' },
				{ tipo: 'reconciliacion_venta', id: 'rec-1' },
			],
		);
		expect(mockTx.evidenciaReversoBancario.createMany).toHaveBeenCalledWith({
			data: [expect.objectContaining({ tenantId: 'tenant-1', origenId: 'rec-1', cuentaId: 'cuenta-1' })],
		});
	});

	it('anula un PEDIDO sin tocar stock, FIFO ni factura', async () => {
		mirarVenta(ventaPedido);
		await svc.anularVentaPorEstado({ ventaId: 'venta-1', motivo: 'error', user: adminUser });

		expect(mockTx.venta.updateMany).toHaveBeenCalledWith(
			expect.objectContaining({
				data: expect.objectContaining({ estado: 'ANULADA' }),
			}),
		);
		expect(mockTx.venta.updateMany).toHaveBeenCalledWith(
			expect.objectContaining({
				data: expect.objectContaining({ deletedAt: expect.any(Date) }),
			}),
		);
		expect(upsertStockUbicacion).not.toHaveBeenCalled();
		expect(revertirMovimientosDeOrigen).not.toHaveBeenCalled();
		expect(allocateFifoForSale).not.toHaveBeenCalled();
		expect(revertirPuntosDeCompra).not.toHaveBeenCalled();
		expect(revertirCompraEnPerfil).not.toHaveBeenCalled();
	});

	it('anula una ENTREGADA revirtiendo stock, kardex y allocations', async () => {
		mirarVenta({ ...ventaPedido, estado: 'ENTREGADA' });
		await svc.anularVentaPorEstado({ ventaId: 'venta-1', motivo: null, user: adminUser });

		expect(upsertStockUbicacion).toHaveBeenCalledWith(
			expect.anything(),
			expect.objectContaining({ productoId: 'prod-1', delta: 2 }),
		);
		expect(revertirMovimientosDeOrigen).toHaveBeenCalled();
		expect(mockTx.purchaseAllocation.deleteMany).toHaveBeenCalled();
		expect(revertirPuntosDeCompra).toHaveBeenCalledExactlyOnceWith(mockTx, { tenantId: 'tenant-1', ventaId: 'venta-1', origen: 'ANULACION' }, true);
		expect(vi.mocked(revertirPuntosDeCompra).mock.invocationCallOrder[0]).toBeGreaterThan(mockTx.venta.updateMany.mock.invocationCallOrder[0]);
		expect(vi.mocked(revertirPuntosDeCompra).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(AuditLogService.logStrict).mock.invocationCallOrder[0]);
	});

	it.each([false, true])('permite reversión sin licencia de automatización, retención solo con licencia: %s', async autorizado => {
		mirarVenta({ ...ventaPedido, estado: 'ENTREGADA' });
		const user = { ...adminUser, role: 'regularUser', planFeatures: { 'ventas-pos': true, 'automatizacion-triggers': autorizado },
			permissions: new Set(['ventas.venta.anular']) } as AuthenticatedUser;
		await svc.anularVentaPorEstado({ ventaId: 'venta-1', user });
		expect(revertirPuntosDeCompra).toHaveBeenCalledExactlyOnceWith(mockTx, { tenantId: 'tenant-1', ventaId: 'venta-1', origen: 'ANULACION' }, autorizado);
	});

	it('no ajusta puntos en una anulación sin cliente', async () => {
		mirarVenta({ ...ventaPedido, estado: 'ENTREGADA', clienteId: null });
		await svc.anularVentaPorEstado({ ventaId: 'venta-1', user: adminUser });
		expect(revertirPuntosDeCompra).not.toHaveBeenCalled();
		expect(revertirCompraEnPerfil).not.toHaveBeenCalled();
	});
	it('propaga el error de reversión dentro de la misma transacción', async () => {
		mirarVenta({ ...ventaPedido, estado: 'ENTREGADA' });
		vi.mocked(revertirPuntosDeCompra).mockRejectedValueOnce(new Error('ledger indisponible'));
		await expect(svc.anularVentaPorEstado({ ventaId: 'venta-1', user: adminUser })).rejects.toThrow('ledger indisponible');
		expect(AuditLogService.logStrict).not.toHaveBeenCalled();
	});

	it('ajusta CDP aunque no existan puntos y aborta en fallo CDP', async () => {
		mirarVenta({ ...ventaPedido, estado: 'ENTREGADA' });
		vi.mocked(revertirPuntosDeCompra).mockResolvedValueOnce(0);
		vi.mocked(revertirCompraEnPerfil).mockRejectedValueOnce(new Error('CDP indisponible'));
		await expect(svc.anularVentaPorEstado({ ventaId: 'venta-1', user: adminUser })).rejects.toThrow('CDP indisponible');
		expect(revertirCompraEnPerfil).toHaveBeenCalledExactlyOnceWith(mockTx, { tenantId: 'tenant-1', ventaId: 'venta-1', origen: 'ANULACION' });
		expect(AuditLogService.logStrict).not.toHaveBeenCalled();
	});

	it('anula una FACTURADA anulando también factura y CxC', async () => {
		const ventaFacturada = {
			...ventaPedido,
			estado: 'FACTURADA',
			factura: { idFactura: 'fac-1', tenantId: 'tenant-1' },
		};
		mirarVenta(ventaFacturada);
		mockTx.cuentaPorCobrar.findMany.mockResolvedValue([{ id: 'cxc-1' } as any]);
		await svc.anularVentaPorEstado({ ventaId: 'venta-1', motivo: null, user: adminUser });

		expect(mockTx.factura.update).toHaveBeenCalledWith(
			expect.objectContaining({
				where: { idFactura: 'fac-1' },
				data: { estado: 'ANULADA' },
			}),
		);
		expect(mockTx.cuentaPorCobrar.updateMany).toHaveBeenCalledWith(
			expect.objectContaining({ data: { estado: 'ANULADA' } }),
		);
	});

	it('permite anular un PEDIDO aunque su turno esté cerrado (sin efectos que revertir)', async () => {
		mirarVenta({ ...ventaPedido, turno: { estado: 'CERRADO', arqueos: [{ id: 'a1' }] } });
		const result = await svc.anularVentaPorEstado({
			ventaId: 'venta-1',
			motivo: null,
			user: adminUser,
		});
		expect(result).toEqual({ ventaId: 'venta-1', anulada: true });
		expect(mockTx.venta.updateMany).toHaveBeenCalledWith(
			expect.objectContaining({
				data: expect.objectContaining({ estado: 'ANULADA' }),
			}),
		);
		expect(upsertStockUbicacion).not.toHaveBeenCalled();
	});

	it('rechaza anular una venta de turno cerrado', async () => {
		mirarVenta({
			...ventaPedido,
			estado: 'ENTREGADA',
			turno: { estado: 'CERRADO', arqueos: [] },
		});
		await expect(
			svc.anularVentaPorEstado({ ventaId: 'venta-1', motivo: null, user: adminUser }),
		).rejects.toMatchObject({ code: 'FINANCIAL_REVERSAL_REQUIRED' });
	});

	it('bloquea anular una venta con devoluciones registradas (VENTA_CON_DEVOLUCIONES)', async () => {
		mirarVenta({ ...ventaPedido, estado: 'ENTREGADA' });
		mockTx.devolucionVenta.count.mockResolvedValue(1);
		await expect(
			svc.anularVentaPorEstado({ ventaId: 'venta-1', motivo: null, user: adminUser }),
		).rejects.toMatchObject({ code: 'VENTA_CON_DEVOLUCIONES' });
		expect(upsertStockUbicacion).not.toHaveBeenCalled();
	});

	it('falla sin efectos si el claim de anulación pierde la carrera', async () => {
		mirarVenta({ ...ventaPedido, estado: 'ENTREGADA' });
		mockTx.venta.updateMany.mockResolvedValue({ count: 0 });
		await expect(
			svc.anularVentaPorEstado({ ventaId: 'venta-1', motivo: null, user: adminUser }),
		).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
		expect(upsertStockUbicacion).not.toHaveBeenCalled();
	});

	it('limpia ofertaId en el claim y restaura la oferta a ACEPTADA al anular', async () => {
		mirarVenta({ ...ventaPedido, ofertaId: 'of-1' });
		await svc.anularVentaPorEstado({ ventaId: 'venta-1', motivo: 'error', user: adminUser });

		expect(mockTx.venta.updateMany).toHaveBeenCalledWith(
			expect.objectContaining({
				data: expect.objectContaining({ estado: 'ANULADA', ofertaId: null }),
			}),
		);
		expect(mockTx.oferta.updateMany).toHaveBeenCalledWith(
			expect.objectContaining({
				where: expect.objectContaining({ id: 'of-1', tenantId: 'tenant-1' }),
				data: { estado: 'ACEPTADA' },
			}),
		);
	});

	it('restaura a ACEPTADA una oferta FACTURADA cuya venta se anula', async () => {
		mirarVenta({
			...ventaPedido,
			estado: 'FACTURADA',
			ofertaId: 'of-2',
			factura: { idFactura: 'fac-1', tenantId: 'tenant-1' },
		});
		mockTx.cuentaPorCobrar.findMany.mockResolvedValue([]);
		await svc.anularVentaPorEstado({ ventaId: 'venta-1', motivo: null, user: adminUser });

		expect(mockTx.oferta.updateMany).toHaveBeenCalledWith(
			expect.objectContaining({ data: { estado: 'ACEPTADA' } }),
		);
	});

	it('no toca la oferta si la venta no tiene vínculo', async () => {
		mirarVenta(ventaPedido);
		await svc.anularVentaPorEstado({ ventaId: 'venta-1', motivo: null, user: adminUser });

		expect(mockTx.oferta.updateMany).not.toHaveBeenCalled();
	});

	describe('H-1 — serialización con la facturación de la oferta', () => {
		it('toma el lock transaccional de la oferta antes de tocar su estado', async () => {
			mirarVenta({ ...ventaPedido, ofertaId: 'of-lock' });
			await svc.anularVentaPorEstado({ ventaId: 'venta-1', motivo: null, user: adminUser });

			// Oferta → contabilidad → venta: verificar identidades y orden,
			// no sólo una llamada genérica que ahora también toma el lock contable.
			expect(mockTx.$executeRaw.mock.calls.map(call => call[1])).toEqual([
				JSON.stringify(['venta-mutation', adminUser.tenantId, 'venta-1']),
				JSON.stringify(['oferta', adminUser.tenantId, 'of-lock']), adminUser.tenantId,
			]);
			const saleLockIndex = mockTx.$queryRaw.mock.calls.findIndex(call => String(call[0]).includes('FROM "Venta"'));
			expect(saleLockIndex).toBeGreaterThanOrEqual(0);
			expect(mockTx.$executeRaw.mock.invocationCallOrder[2])
				.toBeLessThan(mockTx.$queryRaw.mock.invocationCallOrder[saleLockIndex]);
		});

		it('no reabre una oferta FACTURADA cuya venta viva ya tomó el vínculo', async () => {
			mirarVenta({
				...ventaPedido,
				estado: 'FACTURADA',
				ofertaId: 'of-3',
				factura: { idFactura: 'fac-3', tenantId: 'tenant-1' },
			});
			mockTx.cuentaPorCobrar.findMany.mockResolvedValue([]);
			// Una facturación concurrente ya tomó el vínculo de la oferta con
			// otra venta viva: la oferta ya tiene su documento y no debe
			// volver a ACEPTADA (quedaría facturable dos veces).
			mockTx.oferta.findFirst.mockResolvedValue({
				estado: 'FACTURADA',
				venta: { ventaId: 'venta-2', deletedAt: null },
			});

			await svc.anularVentaPorEstado({ ventaId: 'venta-1', motivo: null, user: adminUser });

			expect(mockTx.oferta.updateMany).not.toHaveBeenCalled();
		});

		it('reabre la oferta cuando la venta anulada era la única que la tenía vinculada', async () => {
			mirarVenta({
				...ventaPedido,
				estado: 'FACTURADA',
				ofertaId: 'of-4',
				factura: { idFactura: 'fac-4', tenantId: 'tenant-1' },
			});
			mockTx.cuentaPorCobrar.findMany.mockResolvedValue([]);
			mockTx.oferta.findFirst.mockResolvedValue({
				estado: 'FACTURADA',
				venta: null,
			});

			await svc.anularVentaPorEstado({ ventaId: 'venta-1', motivo: null, user: adminUser });

			expect(mockTx.oferta.updateMany).toHaveBeenCalledWith(
				expect.objectContaining({
					where: expect.objectContaining({ id: 'of-4', tenantId: 'tenant-1' }),
					data: { estado: 'ACEPTADA' },
				}),
			);
		});
	});
});

describe('revalidación del límite de crédito al facturar (C-2)', () => {
	// Usuario con permiso de facturar pero SIN override de crédito:
	// el set explícito de permissions controla el effectivePermissions.
	const vendedorSinOverride = {
		userId: 'user-vendedor',
		name: 'Vendedor',
		email: 'v@test.com',
		role: 'regularUser',
		isActive: true,
		tenantId: 'tenant-1',
		tenantRole: 'manager',
		planFeatures: {
			'ventas-pedidos': true, facturacion: true, 'ventas-factura': true,
			'cuentas-cobrar': true,
		},
		permissions: new Set(['ventas.pedido.gestionar']),
	} as unknown as AuthenticatedUser;

	const managerConOverride = {
		...vendedorSinOverride,
		userId: 'user-manager',
		permissions: undefined,
	} as unknown as AuthenticatedUser;

	function clienteConTope(limiteCredito: number | null, saldoVivo: number) {
		mockTx.cliente.findFirst.mockResolvedValue({ limiteCredito } as never);
		mockTx.cuentaPorCobrar.findMany.mockResolvedValue([
			{ cuentaPorCobrarId: 'cxc-1', montoDeuda: saldoVivo, montoPagado: 0, estado: 'PENDIENTE' },
		] as never);
	}

	it('rechaza facturar a crédito sobre el tope sin permiso: CREDITO_EXCEDIDO, sin factura', async () => {
		mirarVenta({ ...ventaPedido, estado: 'ENTREGADA' });
		clienteConTope(1000, 900);
		vi.mocked(prisma.venta.findUnique).mockResolvedValue(
			{ ...ventaPedido, estado: 'ENTREGADA' } as never,
		);

		await expect(
			svc.facturarVenta({
				ventaId: 'venta-1',
				input: { metodoPago: 'CREDITO', tipoVencimiento: 'fecha', fechaVencimiento: '2026-10-01' },
				user: vendedorSinOverride,
			}),
		).rejects.toMatchObject({ code: 'CREDITO_EXCEDIDO' });
		expect(mockTx.factura.create).not.toHaveBeenCalled();
		expect(mockTx.venta.updateMany).not.toHaveBeenCalled();
	});

	it('rechaza un desglose MIXTO incompatible con la deuda total antes de evaluar tope', async () => {
		mirarVenta({ ...ventaPedido, estado: 'ENTREGADA' });
		clienteConTope(100, 900);

		await expect(
			svc.facturarVenta({
				ventaId: 'venta-1',
				input: {
					metodoPago: 'MIXTO',
					montoEfectivo: 900,
					montoCredito: 100,
					tipoVencimiento: 'fecha',
					fechaVencimiento: '2026-10-01',
				},
				user: vendedorSinOverride,
			}),
		).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
		expect(mockTx.factura.create).not.toHaveBeenCalled();
		expect(prisma.$transaction).not.toHaveBeenCalled();
	});

	it('facturar a crédito con override pasa y audita CREDITO_OVERRIDE', async () => {
		mirarVenta({ ...ventaPedido, estado: 'ENTREGADA' });
		clienteConTope(1000, 900);
		vi.mocked(prisma.venta.findUnique).mockResolvedValue(
			{ ...ventaPedido, estado: 'ENTREGADA' } as never,
		);

		await svc.facturarVenta({
			ventaId: 'venta-1',
			input: { metodoPago: 'CREDITO', tipoVencimiento: 'fecha', fechaVencimiento: '2026-10-01' },
			user: managerConOverride,
		});

		expect(mockTx.factura.create).toHaveBeenCalled();
		expect(AuditLogService.logStrict).toHaveBeenCalledWith(
			expect.objectContaining({
				detalles: expect.objectContaining({ tipo: 'CREDITO_OVERRIDE', limiteCredito: 1000 }),
			}),
			mockTx,
		);
	});

	it('facturar al contado no evalúa el tope', async () => {
		mirarVenta({ ...ventaPedido, estado: 'ENTREGADA' });
		clienteConTope(0, 0);

		await svc.facturarVenta({
			ventaId: 'venta-1',
			input: { metodoPago: 'EFECTIVO', montoEfectivo: 1000 },
			user: vendedorSinOverride,
		});

		expect(mockTx.cliente.findFirst).not.toHaveBeenCalled();
		expect(mockTx.factura.create).toHaveBeenCalled();
	});

	it('un vencimiento plazo sin metodoPago crea deuda por el total y evalúa el tope (B-2)', async () => {
		mirarVenta({ ...ventaPedido, estado: 'ENTREGADA' });
		clienteConTope(1000, 900);
		vi.mocked(prisma.venta.findUnique).mockResolvedValue(
			{ ...ventaPedido, estado: 'ENTREGADA' } as never,
		);

		// El workflow crea una CxC por el total completo aunque no haya
		// metodoPago/montoCredito; el tope se evalúa sobre esa deuda real.
		await expect(
			svc.facturarVenta({
				ventaId: 'venta-1',
				input: { tipoVencimiento: 'plazo' },
				user: vendedorSinOverride,
			}),
		).rejects.toMatchObject({ code: 'CREDITO_EXCEDIDO' });
		expect(mockTx.factura.create).not.toHaveBeenCalled();
	});

	it('CREDITO explícito 0 con entrega positiva a plazo es inconsistente (B-2)', async () => {
		mirarVenta({ ...ventaPedido, estado: 'ENTREGADA' });
		clienteConTope(1000, 900);

		await expect(
			svc.facturarVenta({
				ventaId: 'venta-1',
				input: { metodoPago: 'CREDITO', montoCredito: 0, tipoVencimiento: 'plazo' },
				user: vendedorSinOverride,
			}),
		).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
		expect(mockTx.factura.create).not.toHaveBeenCalled();
		expect(prisma.$transaction).not.toHaveBeenCalled();
	});

	it('plazo dentro del tope pasa, toma el lock de crédito y emite la factura (B-4)', async () => {
		mirarVenta({ ...ventaPedido, estado: 'ENTREGADA' });
		clienteConTope(5000, 900);
		vi.mocked(prisma.venta.findUnique).mockResolvedValue(
			{ ...ventaPedido, estado: 'ENTREGADA' } as never,
		);

		await svc.facturarVenta({
			ventaId: 'venta-1',
			input: { tipoVencimiento: 'plazo' },
			user: vendedorSinOverride,
		});

		expect(mockTx.$executeRaw).toHaveBeenCalled();
		expect(mockTx.factura.create).toHaveBeenCalled();
	});
});
