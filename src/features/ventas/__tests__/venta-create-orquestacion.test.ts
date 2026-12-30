/**
 * @description Tests de orquestación del ciclo en VentaMutationService.create (PVE-T3):
 * el flujo clásico termina ENTREGADA/FACTURADA con efectos; el modo pedido crea la
 * venta en PEDIDO sin efectos de stock/FIFO/factura.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('@/lib/services/inventory-product-lock', () => ({ lockInventoryProducts: vi.fn() }));
vi.mock('@/features/reportes-financieros/lib/temporal-money-snapshot-capture', () => ({
  captureCurrentMoneySnapshot: vi.fn().mockResolvedValue({ status: 'CREATED', snapshotId: 'snapshot-1' }),
}));
vi.mock('@/features/reportes-financieros/lib/temporal-pve-order-capture', () => ({
  captureNewPveOrderMoney: vi.fn().mockResolvedValue({ status: 'CREATED', evidenceId: 'order-evidence-1' }),
  capturePveOrderDiscountEdit: vi.fn().mockResolvedValue({ status: 'CREATED', evidenceId: 'order-evidence-2' }),
}));
vi.mock('@/features/reportes-financieros/lib/temporal-pve-order-repository', () => ({ readPveOrderRow: vi.fn().mockResolvedValue(null) }));
vi.mock('@/lib/services/stock-ubicacion-service', () => ({
	upsertStockUbicacion: vi.fn(),
}));
vi.mock('@/features/inventario/movimientos', () => ({
	registrarMovimiento: vi.fn(),
}));
vi.mock('@/lib/services/fifo-allocation', () => ({
	allocateFifoForSale: vi.fn(),
	getCostoFifoVentaValorado: vi.fn(),
}));
vi.mock('@/features/contabilidad-formal/services/sale-posting-service', () => ({
	emitirCostoVenta: vi.fn(),
}));
vi.mock('@/lib/services/audit-log-service', () => ({
	AuditLogService: { logStrict: vi.fn() },
}));
vi.mock('@/features/ventas/services/facturacion-workflow', () => ({
	applyFacturacionCobroWorkflow: vi.fn(),
}));
// Fronteras explícitas: no simular parcialmente Prisma del ledger y esconder fallos.
vi.mock('@/features/crm/services/cdp-perfil-service', () => ({ registrarCompraEnPerfil: vi.fn().mockResolvedValue(true) }));
vi.mock('@/features/lealtad/services/cashback-ledger-service', () => ({ otorgarCashbackPorUso: vi.fn().mockResolvedValue({ puntos: 100, historialId: 'h1' }) }));
vi.mock('@/features/ventas/services/lealtad-integration', () => ({
  acumularPuntosPorCompraVenta: vi.fn().mockResolvedValue({ puntos: 10, motivo: 'OK' }),
  acumularPuntosPorCompraTx: vi.fn().mockResolvedValue({ puntos: 10, motivo: 'OK' }),
}));
vi.mock('@/features/turnos-pos', () => ({
	getOrCreateTurnoActivo: vi.fn().mockResolvedValue({
		success: true,
		data: { turnoId: 't-1' },
	}),
}));

const { mockTx, mockPrismaExtras } = vi.hoisted(() => {
	const mockTx = {
		turnoPuntoVenta: { findFirst: vi.fn().mockResolvedValue({ id: "turno-1", puntoDeVentaId: "pv-1", estado: "ABIERTO" }) },
		$queryRaw: vi.fn(),
		serieFacturacion: {
			findFirst: vi.fn(),
			create: vi.fn(),
			update: vi.fn(),
		},
		venta: { create: vi.fn(), update: vi.fn() },
		producto: { findUnique: vi.fn() },
		stockUbicacion: { findUnique: vi.fn() },
		factura: { create: vi.fn() },
		cupon: { findFirst: vi.fn(), update: vi.fn() },
		cuponUso: { create: vi.fn(), findFirst: vi.fn(), count: vi.fn() },
		ventaItem: { findMany: vi.fn() },
	};
	const mockPrismaExtras = {
		cupon: { findFirst: vi.fn(), update: vi.fn() },
		cuponUso: { create: vi.fn(), count: vi.fn() },
		programaLealtad: { findFirst: vi.fn() },
	};
	return { mockTx, mockPrismaExtras };
});

vi.mock('@/lib/prisma', () => ({
	prisma: {
		puntoDeVenta: { findFirst: vi.fn() },
		cliente: { findFirst: vi.fn() },
		listaPrecio: { findFirst: vi.fn() },
		producto: { findMany: vi.fn() },
		venta: { findUnique: vi.fn(), findFirst: vi.fn(), update: vi.fn() },
		...mockPrismaExtras,
		$transaction: vi.fn((cb: (tx: unknown) => unknown) => cb(mockTx)),
	},
}));

import { prisma } from '@/lib/prisma';
import { captureCurrentMoneySnapshot } from '@/features/reportes-financieros/lib/temporal-money-snapshot-capture';
import { captureNewPveOrderMoney, capturePveOrderDiscountEdit } from '@/features/reportes-financieros/lib/temporal-pve-order-capture';
import { readPveOrderRow } from '@/features/reportes-financieros/lib/temporal-pve-order-repository';
import { upsertStockUbicacion } from '@/lib/services/stock-ubicacion-service';
import { registrarMovimiento } from '@/features/inventario/movimientos';
import { allocateFifoForSale, getCostoFifoVentaValorado } from '@/lib/services/fifo-allocation';
import { emitirCostoVenta } from '@/features/contabilidad-formal/services/sale-posting-service';
import { getOrCreateTurnoActivo } from '@/features/turnos-pos';
import { acumularPuntosPorCompraVenta, acumularPuntosPorCompraTx } from '@/features/ventas/services/lealtad-integration';
import { otorgarCashbackPorUso } from '@/features/lealtad/services/cashback-ledger-service';
import { registrarCompraEnPerfil } from '@/features/crm/services/cdp-perfil-service';
import { applyFacturacionCobroWorkflow } from '@/features/ventas/services/facturacion-workflow';
import { VentaMutationService } from '@/features/ventas/services/venta-mutation-service';
import type { AuthenticatedUser } from '@/lib/auth-middleware';

const adminUser = {
	userId: 'user-1',
	role: 'admin',
	isActive: true,
	tenantId: 'tenant-1',
	tenantRole: 'manager',
	planFeatures: { facturacion: true, 'ventas-factura': true, 'ventas-pos': true },
} as unknown as AuthenticatedUser;

afterEach(() => vi.unstubAllEnvs());
const items = [{ productoId: 'prod-1', cantidad: 2, precioUnitario: 500 }];

beforeEach(() => {
	vi.clearAllMocks();
	vi.mocked(prisma.venta.findUnique).mockResolvedValue({ ventaId: 'v-1' } as never);
	vi.mocked(prisma.puntoDeVenta.findFirst).mockResolvedValue({
		pvId: 'pv-1',
		listaPrecioId: null,
	} as never);
	vi.mocked(prisma.cliente.findFirst).mockResolvedValue({ listaPrecioId: null } as never);
	vi.mocked(prisma.producto.findMany).mockResolvedValue([
		{ id: 'prod-1', nombre: 'Producto', precioVenta: 500, precios: [] },
	] as never);
	mockTx.venta.create.mockResolvedValue({ ventaId: 'v-1' });
	mockTx.producto.findUnique.mockResolvedValue({
		id: 'prod-1',
		nombre: 'Producto',
		stock: 10,
		precioCosto: 300,
		almacenId: 'alm-1',
		tenantId: 'tenant-1',
	});
	mockTx.stockUbicacion.findUnique.mockResolvedValue({ cantidadDisponible: 10 });
	mockTx.serieFacturacion.findFirst.mockResolvedValue({
		serieId: 'serie-1',
		prefijo: 'FV',
	});
	mockTx.serieFacturacion.update.mockResolvedValue({ consecutivo: 2 });
	mockTx.factura.create.mockResolvedValue({ idFactura: 'fac-1' });
});

describe('create como orquestador del ciclo (PVE-T3)', () => {
	it('blocks a sale that would create a receivable when CxC is not included in the plan', async () => {
		const basicUser = {
			...adminUser,
			role: 'manager',
			planFeatures: {
				'ventas-pos': true,
				facturacion: true,
				'ventas-factura': true,
				'cuentas-cobrar': false,
			},
		};

		await expect(VentaMutationService.create({
			input: {
				puntoDeVentaId: 'pv-1', clienteId: 'c-1', items,
				metodoPago: 'CREDITO', tipoVencimiento: 'plazo',
			},
			user: basicUser as AuthenticatedUser,
		})).rejects.toMatchObject({ code: 'FEATURE_NOT_AVAILABLE' });
		expect(prisma.$transaction).not.toHaveBeenCalled();
	});

	it('does not gate residual credit fields in order mode that does not create an invoice', async () => {
		const basicUser = {
			...adminUser,
			role: 'manager',
			planFeatures: {
				'ventas-pos': true,
				facturacion: true,
				'ventas-factura': true,
				'cuentas-cobrar': false,
			},
		};

		const result = await VentaMutationService.create({
			input: {
				puntoDeVentaId: 'pv-1', clienteId: 'c-1', items,
				modoPedido: true, metodoPago: 'CREDITO', tipoVencimiento: 'plazo',
				fechaVencimiento: '2026-11-15',
			},
			user: basicUser as AuthenticatedUser,
		});

		expect(result).toEqual({ ventaId: 'v-1' });
		expect(mockTx.venta.create).toHaveBeenCalledWith(
			expect.objectContaining({ data: expect.objectContaining({ estado: 'PEDIDO', metodoPago: null }) }),
		);
		expect(mockTx.factura.create).not.toHaveBeenCalled();
		expect(captureCurrentMoneySnapshot).not.toHaveBeenCalled();
		expect(captureNewPveOrderMoney).toHaveBeenCalledExactlyOnceWith(mockTx, { tenantId: 'tenant-1', orderId: 'v-1',
		  documented: { currency: 'CUP', scale: 2, subtotalMinor: '1000', discountMinor: '0', taxMinor: '0', transportMinor: '0', totalMinor: '1000' } });
	});

  it.each([false, true])('solo acumula puntos con prestación activa (%s)', async (activo) => {
    const user = { ...adminUser, role: 'regularUser', permissions: new Set(['ventas.venta.registrar']),
      planFeatures: { ...adminUser.planFeatures, 'lealtad-programa': activo } } as AuthenticatedUser;
    await VentaMutationService.create({ input: { puntoDeVentaId: 'pv-1', clienteId: 'c-1', items,
      metodoPago: 'EFECTIVO', montoEfectivo: 1000 }, user });
    if (activo) expect(acumularPuntosPorCompraTx).toHaveBeenCalledWith(mockTx, {
      clienteId: 'c-1', ventaId: 'v-1', tenantId: 'tenant-1',
    });
    else expect(acumularPuntosPorCompraTx).not.toHaveBeenCalled();
    expect(acumularPuntosPorCompraVenta).not.toHaveBeenCalled();
    expect(captureCurrentMoneySnapshot).toHaveBeenCalledExactlyOnceWith(mockTx, expect.objectContaining({
      tenantId: 'tenant-1', kind: 'SALE', id: 'v-1', saleId: 'v-1', currency: 'CUP', scale: 2,
      totalMinor: '1000', merchandiseSubtotalMinor: '1000', combinedDiscountMinor: '0', taxMinor: '0', transportMinor: '0',
    }));
    if (activo) expect(registrarCompraEnPerfil).toHaveBeenCalledOnce();
    else expect(registrarCompraEnPerfil).not.toHaveBeenCalled();
  });

  it('CDP registra una compra con lealtad desactivada, sin puntos', async () => {
    const user = { ...adminUser, role: 'regularUser', permissions: new Set(['ventas.venta.registrar']),
      planFeatures: { ...adminUser.planFeatures, 'crm-cdp': true, 'lealtad-programa': false } } as AuthenticatedUser;
    await VentaMutationService.create({ input: { puntoDeVentaId: 'pv-1', clienteId: 'c-1', items,
      metodoPago: 'EFECTIVO', montoEfectivo: 1000 }, user });
    expect(registrarCompraEnPerfil).toHaveBeenCalledExactlyOnceWith(mockTx, { tenantId: 'tenant-1', clienteId: 'c-1', ventaId: 'v-1' });
    expect(acumularPuntosPorCompraTx).not.toHaveBeenCalled();
  });

  it('propaga un fallo real de captura documental en lugar de continuar efectos de venta', async () => {
    const error = new Error('persistencia documental fallida');
    vi.mocked(captureCurrentMoneySnapshot).mockRejectedValueOnce(error);
    const input = { puntoDeVentaId: 'pv-1', clienteId: 'c-1', items, metodoPago: 'EFECTIVO' as const, montoEfectivo: 1000 };
    await expect(VentaMutationService.create({ input, user: adminUser })).rejects.toBe(error);
    expect(upsertStockUbicacion).not.toHaveBeenCalled();
    expect(mockTx.factura.create).not.toHaveBeenCalled();
  });

  it('si falla el ledger dentro de la venta, falla el checkout y no devuelve venta confirmada', async () => {
    const error = new Error('fallo ledger inyectado');
    vi.mocked(acumularPuntosPorCompraTx).mockRejectedValueOnce(error);
    const input = { puntoDeVentaId: 'pv-1', clienteId: 'c-1', items, metodoPago: 'EFECTIVO' as const, montoEfectivo: 1000 };
    await expect(VentaMutationService.create({ input, user: adminUser })).rejects.toThrow('fallo ledger inyectado');
    expect(prisma.venta.findUnique).not.toHaveBeenCalled();
  });

  it('si falla CDP, propaga error; no otorga puntos ni devuelve una venta exitosa', async () => {
    vi.mocked(registrarCompraEnPerfil).mockRejectedValueOnce(new Error('CDP indisponible'));
    const input = { puntoDeVentaId: 'pv-1', clienteId: 'c-1', items, metodoPago: 'EFECTIVO' as const, montoEfectivo: 1000 };
    await expect(VentaMutationService.create({ input, user: adminUser })).rejects.toThrow('CDP indisponible');
    expect(registrarCompraEnPerfil).toHaveBeenCalledExactlyOnceWith(mockTx, { tenantId: 'tenant-1', clienteId: 'c-1', ventaId: 'v-1' });
    expect(acumularPuntosPorCompraTx).not.toHaveBeenCalled();
    expect(acumularPuntosPorCompraVenta).not.toHaveBeenCalled();
    expect(prisma.venta.findUnique).not.toHaveBeenCalled();
  });

	it('flujo clásico con cliente y plan de facturación termina FACTURADA', async () => {
		const result = await VentaMutationService.create({
			input: {
				puntoDeVentaId: 'pv-1',
				clienteId: 'c-1',
				items,
				metodoPago: 'EFECTIVO',
				montoEfectivo: 1000,
			},
			user: adminUser,
		});
		expect(result).toEqual({ ventaId: 'v-1' });
		expect(mockTx.venta.create).toHaveBeenCalledWith(
			expect.objectContaining({
				data: expect.objectContaining({ estado: 'FACTURADA', metodoPago: 'EFECTIVO' }),
			}),
		);
		expect(upsertStockUbicacion).toHaveBeenCalled();
		expect(allocateFifoForSale).toHaveBeenCalled();
		expect(mockTx.factura.create).toHaveBeenCalled();
    const compra = { tenantId: 'tenant-1', clienteId: 'c-1', ventaId: 'v-1' };
    expect(registrarCompraEnPerfil).toHaveBeenCalledExactlyOnceWith(mockTx, compra);
    expect(acumularPuntosPorCompraTx).toHaveBeenCalledExactlyOnceWith(mockTx, compra);
    expect(prisma.$transaction).toHaveBeenCalledOnce();
    expect(acumularPuntosPorCompraVenta).not.toHaveBeenCalled();
	});

	it('flujo clásico sin cliente termina ENTREGADA con efectos de stock', async () => {
		await VentaMutationService.create({
			input: { puntoDeVentaId: 'pv-1', items, metodoPago: 'EFECTIVO', montoEfectivo: 1000 },
			user: adminUser,
		});
		expect(mockTx.venta.create).toHaveBeenCalledWith(
			expect.objectContaining({
				data: expect.objectContaining({ estado: 'ENTREGADA' }),
			}),
		);
		expect(upsertStockUbicacion).toHaveBeenCalled();
		expect(allocateFifoForSale).toHaveBeenCalled();
		expect(mockTx.factura.create).not.toHaveBeenCalled();
    expect(registrarCompraEnPerfil).not.toHaveBeenCalled();
    expect(acumularPuntosPorCompraTx).not.toHaveBeenCalled();
	});

	it('modo pedido crea en PEDIDO sin stock, FIFO, factura ni pago persistido', async () => {
		await VentaMutationService.create({
			input: {
				puntoDeVentaId: 'pv-1',
				clienteId: 'c-1',
				items,
				modoPedido: true,
				metodoPago: 'EFECTIVO',
				montoEfectivo: 1000,
			},
			user: adminUser,
		});
		expect(mockTx.venta.create).toHaveBeenCalledWith(
			expect.objectContaining({
				data: expect.objectContaining({ estado: 'PEDIDO', metodoPago: null }),
			}),
		);
		expect(upsertStockUbicacion).not.toHaveBeenCalled();
		expect(registrarMovimiento).not.toHaveBeenCalled();
		expect(allocateFifoForSale).not.toHaveBeenCalled();
		expect(mockTx.factura.create).not.toHaveBeenCalled();
    expect(registrarCompraEnPerfil).not.toHaveBeenCalled();
    expect(acumularPuntosPorCompraTx).not.toHaveBeenCalled();
	});

	it('persiste recibido y vuelto derivado en ventas de efectivo (VC-T2)', async () => {
		await VentaMutationService.create({
			input: {
				puntoDeVentaId: 'pv-1',
				items,
				metodoPago: 'EFECTIVO',
				montoEfectivo: 1000,
				montoRecibidoEfectivo: 1500,
			},
			user: adminUser,
		});
		expect(mockTx.venta.create).toHaveBeenCalledWith(
			expect.objectContaining({
				data: expect.objectContaining({
					montoRecibidoEfectivo: 1500,
					cambioDevuelto: 500,
				}),
			}),
		);
	});

	it('sin efectivo los campos de vuelto quedan nulos', async () => {
		await VentaMutationService.create({
			input: {
				puntoDeVentaId: 'pv-1',
				items,
				metodoPago: 'TARJETA',
				montoTarjeta: 1000,
			},
			user: adminUser,
		});
		expect(mockTx.venta.create).toHaveBeenCalledWith(
			expect.objectContaining({
				data: expect.objectContaining({
					montoRecibidoEfectivo: null,
					cambioDevuelto: null,
				}),
			}),
		);
	});

	it('la respuesta conserva la forma actual (venta creada)', async () => {
		const result = await VentaMutationService.create({
			input: { puntoDeVentaId: 'pv-1', items, metodoPago: 'EFECTIVO', montoEfectivo: 1000 },
			user: adminUser,
		});
		expect(result).toEqual({ ventaId: 'v-1' });
	});

	it('devenga el costo FIFO en la capa formal cuando la mercaderia sale del inventario', async () => {
		const modoAnterior = process.env.CONTABILIDAD_FORMAL_MODE;
		process.env.CONTABILIDAD_FORMAL_MODE = 'shadow';
		try {
			const fechaVenta = new Date('2026-11-03T10:00:00.000Z');
			mockTx.venta.create.mockResolvedValue({ ventaId: 'v-1', createdAt: fechaVenta });
			vi.mocked(getCostoFifoVentaValorado).mockResolvedValue({
				montoFuncional: 600,
				monedaFuncional: 'CUP',
				cantidad: 2,
				fuentesSinTasa: [],
			});

			await VentaMutationService.create({
				input: { puntoDeVentaId: 'pv-1', items, metodoPago: 'EFECTIVO', montoEfectivo: 1000 },
				user: adminUser,
			});

			expect(getCostoFifoVentaValorado).toHaveBeenCalledWith(
				expect.anything(),
				'tenant-1',
				'v-1',
			);
			expect(emitirCostoVenta).toHaveBeenCalledWith(
				expect.anything(),
				{ tenantId: 'tenant-1', userId: 'user-1' },
				{
					ventaId: 'v-1',
					fecha: fechaVenta,
					costoFifo: 600,
					monedaFuncional: 'CUP',
				},
			);
		} finally {
			if (modoAnterior === undefined) delete process.env.CONTABILIDAD_FORMAL_MODE;
			else process.env.CONTABILIDAD_FORMAL_MODE = modoAnterior;
		}
	});

	it('no devenga el costo FIFO mientras la capa formal esta apagada', async () => {
		const modoAnterior = process.env.CONTABILIDAD_FORMAL_MODE;
		delete process.env.CONTABILIDAD_FORMAL_MODE;
		try {
			await VentaMutationService.create({
				input: { puntoDeVentaId: 'pv-1', items, metodoPago: 'EFECTIVO', montoEfectivo: 1000 },
				user: adminUser,
			});

			expect(getCostoFifoVentaValorado).not.toHaveBeenCalled();
			expect(emitirCostoVenta).not.toHaveBeenCalled();
		} finally {
			if (modoAnterior !== undefined) process.env.CONTABILIDAD_FORMAL_MODE = modoAnterior;
		}
	});
});

describe('política de canje en el POS', () => {
  const conCupon = { puntoDeVentaId: 'pv-1', items, cuponCodigo: 'NO-EXISTE' };

  it.each([null, 'c-1'])('rechaza cupón explícito inválido con política estricta, cliente %s', async (clienteId) => {
    vi.mocked(prisma.puntoDeVenta.findFirst).mockResolvedValue({
      pvId: 'pv-1', listaPrecioId: null, cuponPolitica: 'ESTRICTA',
    } as never);
    vi.mocked(prisma.cupon.findFirst).mockResolvedValue(null);
    await expect(VentaMutationService.create({
      input: { ...conCupon, clienteId }, user: adminUser,
    })).rejects.toMatchObject({ code: 'CUPON_INVALIDO' });
    expect(getOrCreateTurnoActivo).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(mockTx.venta.create).not.toHaveBeenCalled();
  });

  it.each([null, 'TOLERANTE'])('permite venta sin beneficio en política %s y sin cliente', async (cuponPolitica) => {
    vi.mocked(prisma.puntoDeVenta.findFirst).mockResolvedValue({
      pvId: 'pv-1', listaPrecioId: null, cuponPolitica,
    } as never);
    await VentaMutationService.create({ input: { ...conCupon, metodoPago: 'EFECTIVO', montoEfectivo: 1000 }, user: adminUser });
    expect(mockTx.venta.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ total: 1000, descuento: 0 }),
    }));
    expect(prisma.cupon.findFirst).not.toHaveBeenCalled();
  });
});

describe('resolución server-side del cupón POS', () => {
  const cupon = {
    cuponId: 'cup-1', codigo: 'VIP', tipo: 'PORCENTAJE', valor: 10,
    usoMinimo: null, usoMaximo: null, vecesMaximo: null, vecesPorCliente: null,
    validoDesde: new Date('2020-01-01'), validoHasta: null, activo: true,
    aplicableA: 'CATEGORIA', filtros: { categoriaIds: ['cat-real'] },
    canalAplicacion: 'POS', segmentoTarget: 'VIP', vecesUsado: 0,
  };
  const input = { puntoDeVentaId: 'pv-1', clienteId: 'c-1', items, cuponCodigo: ' vip ' };

  beforeEach(() => {
    vi.mocked(prisma.puntoDeVenta.findFirst).mockResolvedValue({
      pvId: 'pv-1', listaPrecioId: null, cuponPolitica: 'ESTRICTA',
    } as never);
    vi.mocked(prisma.cliente.findFirst).mockResolvedValue({ listaPrecioId: null, segmento: 'VIP' } as never);
    vi.mocked(prisma.producto.findMany).mockResolvedValue([
      { id: 'prod-1', nombre: 'Producto', categoriaId: 'cat-real', precioVenta: 500, precios: [] },
    ] as never);
    vi.mocked(prisma.cupon.findFirst).mockResolvedValue(cupon as never);
    vi.mocked(prisma.cuponUso.count).mockResolvedValue(0);
    mockTx.cupon.findFirst.mockResolvedValue(cupon);
    mockTx.$queryRaw.mockReset().mockResolvedValueOnce([{ id: 'turno-1' }]).mockResolvedValueOnce([{ clienteId: 'c-1' }]).mockResolvedValueOnce([{ cuponId: 'cup-1' }]);
    mockTx.cuponUso.findFirst.mockResolvedValue(null);
    mockTx.cuponUso.count.mockResolvedValue(0);
  });

  describe('cashback POS D3', () => {
    const programa = { programaId: 'p1', activo: true, monedaCanje: 'CUP', puntosMinimos: 100, valorCanje: 100 };
    beforeEach(() => {
      vi.stubEnv('CRM_CASHBACK_PUNTOS_ENABLED', 'true');
      const cash = { ...cupon, tipo: 'CASHBACK_PUNTOS' };
      vi.mocked(prisma.cupon.findFirst).mockResolvedValue(cash as never);
      vi.mocked(prisma.programaLealtad.findFirst).mockResolvedValue(programa as never);
      mockTx.cupon.findFirst.mockResolvedValue(cash);
      mockTx.$queryRaw.mockResolvedValueOnce([programa]);
      mockTx.ventaItem.findMany.mockImplementation(async () => mockTx.venta.create.mock.calls[0][0].data.items.create);
    });
    it('cotiza cashback sin descuento ni reserva y exige gate explícito', async () => {
      expect(await VentaMutationService.cotizarCupon({ input, user: adminUser })).toEqual({ total: 1000, descuentoCupon: 0, cashbackPuntos: 100 });
      expect(mockTx.venta.create).not.toHaveBeenCalled();
      vi.stubEnv('CRM_CASHBACK_PUNTOS_ENABLED', 'false');
      await expect(VentaMutationService.cotizarCupon({ input, user: adminUser })).rejects.toMatchObject({ code: 'CUPON_INVALIDO' });
    });
    it('confirma monto intacto, snapshot por línea y ledger independiente en la misma transacción', async () => {
      await VentaMutationService.create({ input: { ...input, cashbackPuntosEsperados: 100, metodoPago: 'EFECTIVO', montoEfectivo: 1000 }, user: adminUser });
      expect(mockTx.venta.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ total: 1000, descuento: 0, montoEfectivo: 1000 }) }));
      const itemId = mockTx.venta.create.mock.calls[0][0].data.items.create[0].id;
      expect(mockTx.cuponUso.create).toHaveBeenCalledWith({ data: expect.objectContaining({
        descuentoAplicado: 0, cashbackPuntos: 100, cashbackProgramaId: 'p1',
        cashbackLineas: { create: [{ ventaItemId: itemId, cantidadOriginal: 2, baseElegibleCentavos: 1000 }] },
      }) });
      expect(otorgarCashbackPorUso).toHaveBeenCalledWith(mockTx, { tenantId: 'tenant-1', clienteId: 'c-1', ventaId: 'v-1' });
      expect(vi.mocked(otorgarCashbackPorUso).mock.invocationCallOrder[0]).toBeGreaterThan(mockTx.cuponUso.create.mock.invocationCallOrder[0]);
    });
    it.each([undefined, 99])('rechaza puntos no confirmados o cotización obsoleta (%s)', async cashbackPuntosEsperados => {
      await expect(VentaMutationService.create({ input: { ...input, cashbackPuntosEsperados }, user: adminUser })).rejects.toMatchObject({ code: 'CUPON_INVALIDO' });
      expect(mockTx.venta.create).not.toHaveBeenCalled();
    });
    it('rechaza cambio de porcentaje bajo lock aunque el total a cobrar siga igual', async () => {
      mockTx.cupon.findFirst.mockResolvedValue({ ...cupon, tipo: 'CASHBACK_PUNTOS', valor: 20 });
      await expect(VentaMutationService.create({ input: { ...input, cashbackPuntosEsperados: 100, metodoPago: 'EFECTIVO', montoEfectivo: 1000 }, user: adminUser }))
        .rejects.toMatchObject({ code: 'CUPON_INVALIDO' });
      expect(mockTx.cuponUso.create).not.toHaveBeenCalled();
      expect(otorgarCashbackPorUso).not.toHaveBeenCalled();
    });
    it('no convierte cashback cotizado en compra sin beneficio bajo política tolerante', async () => {
      vi.mocked(prisma.puntoDeVenta.findFirst).mockResolvedValue({ pvId: 'pv-1', listaPrecioId: null, cuponPolitica: 'TOLERANTE' } as never);
      vi.stubEnv('CRM_CASHBACK_PUNTOS_ENABLED', 'false');
      await expect(VentaMutationService.create({ input: { ...input, cashbackPuntosEsperados: 100 }, user: adminUser })).rejects.toMatchObject({ code: 'CUPON_INVALIDO' });
      expect(mockTx.venta.create).not.toHaveBeenCalled();
    });
  });

  it('cotiza el neto usando las mismas líneas y reglas sin crear turno ni reservar cupo', async () => {
    const quote = await VentaMutationService.cotizarCupon({
      input: { ...input, descuento: 50, cargoTransporte: 20 }, user: adminUser,
    });
    expect(quote).toEqual({ total: 870, descuentoCupon: 100 });
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(getOrCreateTurnoActivo).not.toHaveBeenCalled();
    expect(mockTx.cuponUso.create).not.toHaveBeenCalled();
  });

  it('cotiza sin descuento en política tolerante, sin escribir', async () => {
    vi.mocked(prisma.puntoDeVenta.findFirst).mockResolvedValue({
      pvId: 'pv-1', listaPrecioId: null, cuponPolitica: 'TOLERANTE',
    } as never);
    vi.mocked(prisma.cupon.findFirst).mockResolvedValue(null);
    expect(await VentaMutationService.cotizarCupon({ input, user: adminUser }))
      .toEqual({ total: 1000, descuentoCupon: 0 });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('rechaza cupón inválido estricto sin efectos, incluso al cotizar', async () => {
    vi.mocked(prisma.cupon.findFirst).mockResolvedValue(null);
    await expect(VentaMutationService.cotizarCupon({ input, user: adminUser }))
      .rejects.toMatchObject({ code: 'CUPON_INVALIDO' });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('no cotiza cupones sin licencia ni permiso de registrar ventas', async () => {
    await expect(VentaMutationService.cotizarCupon({
      input, user: { ...adminUser, role: 'regularUser', planFeatures: {} } as AuthenticatedUser,
    })).rejects.toMatchObject({ code: 'FEATURE_NOT_AVAILABLE' });
    await expect(VentaMutationService.cotizarCupon({
      input, user: { ...adminUser, role: 'regularUser', planFeatures: {
        ...adminUser.planFeatures, 'cupones-promociones': true,
      }, permissions: new Set() },
    })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(prisma.puntoDeVenta.findFirst).not.toHaveBeenCalled();
  });

  it('valida el segmento y la categoría del tenant, resuelve código y descuenta importe autorizado', async () => {
    await VentaMutationService.create({ input: { ...input, metodoPago: 'EFECTIVO', montoEfectivo: 900 }, user: adminUser });
    expect(prisma.cliente.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: { clienteId: 'c-1', tenantId: 'tenant-1' },
      select: expect.objectContaining({ segmento: true }),
    }));
    expect(prisma.cupon.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: { tenantId: 'tenant-1', codigo: 'VIP', activo: true },
    }));
    expect(mockTx.venta.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ total: 900, descuento: 100 }),
    }));
    expect(mockTx.cuponUso.create).toHaveBeenCalledTimes(1);
  });

  it.each([null, 'NUEVO'])('rechaza segmento real %s antes de escritura', async (segmento) => {
    vi.mocked(prisma.cliente.findFirst).mockResolvedValue({ listaPrecioId: null, segmento } as never);
    await expect(VentaMutationService.create({ input, user: adminUser })).rejects.toMatchObject({ code: 'CUPON_INVALIDO' });
    expect(mockTx.venta.create).not.toHaveBeenCalled();
  });
  it('reconcilia el monto del pago y factura con el total autorizado tras el cupón', async () => {
    await VentaMutationService.create({ input: {
      ...input, metodoPago: 'MIXTO', montoTarjeta: 500, montoTransferencia: 400,
    }, user: adminUser });
    expect(mockTx.venta.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ total: 900, descuento: 100, montoTarjeta: 500, montoTransferencia: 400, cambioDevuelto: null }),
    }));
    expect(mockTx.factura.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ total: 900, descuento: 100 }),
    }));
  });

  it.each([800, 1000])('rechaza cobro por %s distinto del neto antes de escribir', async (montoEfectivo) => {
    await expect(VentaMutationService.create({ input: {
      ...input, metodoPago: 'EFECTIVO', montoEfectivo,
    }, user: adminUser })).rejects.toMatchObject({ code: 'CUPON_TOTAL_INCONSISTENTE' });
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(getOrCreateTurnoActivo).not.toHaveBeenCalled();
  });

  it('si tolerante omite cupón inválido, no cobra un importe reducido', async () => {
    vi.mocked(prisma.puntoDeVenta.findFirst).mockResolvedValue({
      pvId: 'pv-1', listaPrecioId: null, cuponPolitica: 'TOLERANTE',
    } as never);
    vi.mocked(prisma.cupon.findFirst).mockResolvedValue(null);
    await expect(VentaMutationService.create({ input: {
      ...input, metodoPago: 'EFECTIVO', montoEfectivo: 900,
    }, user: adminUser })).rejects.toMatchObject({ code: 'CUPON_TOTAL_INCONSISTENTE' });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('si el descuento cambió entre cotización y transacción, aborta antes de stock o factura', async () => {
    mockTx.cupon.findFirst.mockResolvedValue({ ...cupon, valor: 5 });
    await expect(VentaMutationService.create({ input: { ...input, metodoPago: 'EFECTIVO', montoEfectivo: 900 }, user: adminUser })).rejects.toMatchObject({ code: 'CUPON_INVALIDO' });
    expect(prisma.$transaction).toHaveBeenCalled();
    expect(upsertStockUbicacion).not.toHaveBeenCalled();
    expect(mockTx.factura.create).not.toHaveBeenCalled();
    expect(mockTx.cuponUso.create).not.toHaveBeenCalled();
  });

  it('si desaparece el cupón original, no aplica el mismo código a otro ID', async () => {
    mockTx.$queryRaw.mockReset().mockResolvedValueOnce([{ id: 'turno-1' }]).mockResolvedValueOnce([{ clienteId: 'c-1' }]).mockResolvedValueOnce([]);
    mockTx.cupon.findFirst.mockResolvedValue({ ...cupon, cuponId: 'cup-reemplazo' });
    await expect(VentaMutationService.create({ input: { ...input, metodoPago: 'EFECTIVO', montoEfectivo: 900 }, user: adminUser })).rejects.toMatchObject({ code: 'CUPON_INVALIDO' });
    expect(mockTx.cuponUso.create).not.toHaveBeenCalled();
  });

});


describe('edición de venta protege marcador CDP', () => {
  it('solo actualiza campos mutables y acota el write al tenant', async () => {
    vi.mocked(prisma.venta.findFirst).mockResolvedValue({ ventaId: 'v-1' } as never);
    vi.mocked(prisma.venta.update).mockResolvedValue({ ventaId: 'v-1' } as never);
    await VentaMutationService.update({ user: adminUser, input: { ventaId: 'v-1', observaciones: 'nota',
      cdpCompraProcesada: false, tenantId: 'ajeno', estado: 'PEDIDO' } as never });
    expect(prisma.venta.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { ventaId: 'v-1', tenantId: 'tenant-1', deletedAt: null }, data: { observaciones: 'nota' },
    }));
  });
  it.each(['ENTREGADA', 'FACTURADA'])('impide modificar descuento histórico de venta %s', async estado => {
    vi.mocked(prisma.venta.findFirst).mockResolvedValue({ ventaId: 'v1', estado, total: 900, descuento: 100,
      items: [{ total: 1000 }] } as never);
    await expect(VentaMutationService.update({ user: adminUser, input: { ventaId: 'v1', descuento: 0 } }))
      .rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    expect(prisma.venta.update).not.toHaveBeenCalled();
  });
  it('recalcula neto de pedido pendiente conservando envío y usa condición contra carrera de entrega', async () => {
    vi.mocked(prisma.venta.findFirst).mockResolvedValue({ ventaId: 'v1', estado: 'PEDIDO', total: 920, descuento: 100,
      items: [{ total: 1000 }] } as never);
    const before = { tenantId: 'tenant-1', ventaId: 'v1', estado: 'PEDIDO', total: 920, descuento: 100 };
    vi.mocked(readPveOrderRow).mockResolvedValueOnce(before as never);
    await VentaMutationService.update({ user: adminUser, input: { ventaId: 'v1', descuento: 200 } });
    expect(mockTx.venta.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { ventaId: 'v1', tenantId: 'tenant-1', deletedAt: null, estado: 'PEDIDO', total: 920, descuento: 100 },
      data: { descuento: 200, total: 820 },
    }));
    expect(capturePveOrderDiscountEdit).toHaveBeenCalledExactlyOnceWith(mockTx, { tenantId: 'tenant-1', orderId: 'v1', before });
    expect(prisma.venta.update).not.toHaveBeenCalled();
  });
  it.each([-1, 1.5, 1001])('rechaza descuento de pedido inválido %s', async descuento => {
    vi.mocked(prisma.venta.findFirst).mockResolvedValue({ ventaId: 'v1', estado: 'PEDIDO', total: 920, descuento: 100,
      items: [{ total: 1000 }] } as never);
    await expect(VentaMutationService.update({ user: adminUser, input: { ventaId: 'v1', descuento } }))
      .rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    expect(prisma.venta.update).not.toHaveBeenCalled();
  });

});

describe('descuento manual sobre subtotal resuelto por el servidor', () => {
  const base = { puntoDeVentaId: 'pv-1', turnoId: 'turno-1', items };

  it.each([false, true])('rechaza descuento mayor que la mercancía aun con transporte (pedido=%s)', async modoPedido => {
    await expect(VentaMutationService.create({
      input: { ...base, descuento: 1001, cargoTransporte: 200, modoPedido },
      user: adminUser,
    })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('cotizar tampoco admite un descuento manual fuera de rango', async () => {
    await expect(VentaMutationService.cotizarCupon({
      input: { ...base, descuento: 1001, cuponCodigo: 'VIP' }, user: adminUser,
    })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    expect(prisma.cupon.findFirst).not.toHaveBeenCalled();
  });

  it('un descuento igual al subtotal conserva el cargo de transporte', async () => {
    await VentaMutationService.create({
      input: { ...base, descuento: 1000, cargoTransporte: 200, metodoPago: 'EFECTIVO', montoEfectivo: 200 },
      user: adminUser,
    });
    expect(mockTx.venta.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ total: 200, descuento: 1000 }),
    }));
  });

  it('rechaza neto fuera del rango de persistencia sin abrir transacción', async () => {
    await expect(VentaMutationService.create({
      input: { ...base, cargoTransporte: 2147483647 }, user: adminUser,
    })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});

describe('consistencia del cobro contra el neto confirmado', () => {
  const base = { puntoDeVentaId: 'pv-1', turnoId: 'turno-1', items };
  it.each([
    {},
    { metodoPago: 'EFECTIVO' },
    { metodoPago: 'EFECTIVO', montoEfectivo: 999 },
    { metodoPago: 'EFECTIVO', montoTarjeta: 1000 },
    { metodoPago: 'TARJETA', montoTarjeta: 900, montoEfectivo: 100 },
    { montoEfectivo: 1000 },
    { metodoPago: 'TRANSFERENCIA', montoTransferencia: 1000, montoRecibidoEfectivo: 500 },
    { metodoPago: 'CREDITO' },
  ] as const)('rechaza un cobro omitido o incompatible (%o) antes de escribir', async campos => {
    await expect(VentaMutationService.create({
      input: { ...base, ...campos }, user: adminUser,
    })).rejects.toMatchObject({ code: 'COBRO_INCONSISTENTE' });
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(getOrCreateTurnoActivo).not.toHaveBeenCalled();
  });

  it('permite neto cero sin cobro', async () => {
    await VentaMutationService.create({ input: { ...base, descuento: 1000 }, user: adminUser });
    expect(mockTx.venta.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ total: 0, metodoPago: null }),
    }));
  });

  it('rechaza crédito sin vencimiento y conserva pedidos sin datos de pago', async () => {
    await expect(VentaMutationService.create({
      input: { ...base, clienteId: 'c-1', metodoPago: 'CREDITO' }, user: adminUser,
    })).rejects.toMatchObject({ code: 'COBRO_INCONSISTENTE' });
    expect(prisma.$transaction).not.toHaveBeenCalled();
    await VentaMutationService.create({ input: { ...base, modoPedido: true }, user: adminUser });
    expect(mockTx.venta.create).toHaveBeenLastCalledWith(expect.objectContaining({
      data: expect.objectContaining({ estado: 'PEDIDO', metodoPago: null }),
    }));
  });
});

describe('una factura pendiente no registra un cobro al contado', () => {
  const base = { puntoDeVentaId: 'pv-1', turnoId: 'turno-1', clienteId: 'c-1', items };
  it.each([
    { tipoVencimiento: 'plazo', metodoPago: 'EFECTIVO', montoEfectivo: 1000 },
    { tipoVencimiento: 'fecha', fechaVencimiento: '2030-01-01', metodoPago: 'MIXTO', montoEfectivo: 500, montoCredito: 500 },
    { tipoVencimiento: 'contra_pago', metodoPago: 'CREDITO', montoCredito: 1000 },
  ] as const)('rechaza vencimiento incompatible con el método (%o)', async campos => {
    await expect(VentaMutationService.create({ input: { ...base, ...campos }, user: adminUser }))
      .rejects.toMatchObject({ code: 'COBRO_INCONSISTENTE' });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('no mezcla caja y banco para una factura con una sola cuenta de cobro', async () => {
    await expect(VentaMutationService.create({ input: {
      ...base, metodoPago: 'MIXTO', montoEfectivo: 500, montoTarjeta: 500,
    }, user: adminUser })).rejects.toMatchObject({ code: 'COBRO_MIXTO_NO_CONFIGURADO' });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('admite una factura pendiente explícita sin registrar dinero recibido', async () => {
    await VentaMutationService.create({
      input: { ...base, tipoVencimiento: 'plazo' }, user: adminUser,
    });
    expect(mockTx.venta.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ total: 1000, montoEfectivo: null, montoRecibidoEfectivo: null }),
    }));
    expect(mockTx.factura.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ estado: 'PENDIENTE', total: 1000 }),
    }));
  });

  it('emite factura de neto cero sin cobro, deuda ni licencia CxC', async () => {
    const user = { ...adminUser, role: 'regularUser', permissions: new Set(['ventas.venta.registrar']),
      planFeatures: { ...adminUser.planFeatures, 'cuentas-cobrar': false } } as AuthenticatedUser;
    await VentaMutationService.create({
      input: { ...base, tipoVencimiento: 'plazo', descuento: 1000 }, user,
    });
    expect(mockTx.factura.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ estado: 'PAGADA', total: 0, fechaVencimiento: null }),
    }));
    expect(applyFacturacionCobroWorkflow).not.toHaveBeenCalled();
  });
});
