import { Prisma } from "@/generated/prisma/client";
/**
 * @description Tests de integridad de precios server-side en la creación de ventas (LP-0).
 * El servidor re-resuelve cada precioUnitario con la cadena cliente > PV > base;
 * las desviaciones se rechazan (PRICE_MISMATCH) salvo permiso ventas.precio.override,
 * que las acepta dejando rastro en auditoría.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { expectActionFailure, expectActionSuccess } from "@/test/action-response";

vi.mock('@/features/reportes-financieros/lib/temporal-money-snapshot-capture', () => ({
  captureCurrentMoneySnapshot: vi.fn().mockResolvedValue({ status: 'CREATED', snapshotId: 'snapshot-1' }),
}));
vi.mock("@/lib/server-actions/get-current-user");
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/services/fifo-allocation", () => ({
	allocateFifoForSale: vi.fn(),
}));
vi.mock("@/lib/services/audit-log-service", () => ({
	AuditLogService: { logStrict: vi.fn() },
}));

const { mockTx, mockPrismaExtras } = vi.hoisted(() => {
	const mockTx = {
		turnoPuntoVenta: { findFirst: vi.fn().mockResolvedValue({ id: "turno-1", puntoDeVentaId: "pv-1", estado: "ABIERTO" }) },
		$queryRaw: vi.fn(),
		serieFacturacion: { findFirst: vi.fn(), create: vi.fn(), update: vi.fn() },
		venta: { create: vi.fn(), findUnique: vi.fn() },
		factura: { create: vi.fn(), update: vi.fn() },
		auditLog: { create: vi.fn() },
		stockUbicacion: {
			findUnique: vi.fn(),
			upsert: vi.fn(),
			updateMany: vi.fn().mockResolvedValue({ count: 1 }),
		},
		stockMoveLine: {
			upsert: vi.fn().mockResolvedValue({ id: "move-1" }),
		},
		producto: {
			findUnique: vi.fn(),
			findUniqueOrThrow: vi.fn(),
		},
	};
	const mockPrismaExtras = {
		cupon: { findFirst: vi.fn(), update: vi.fn() },
		cuponUso: { create: vi.fn() },
		programaLealtad: { findFirst: vi.fn() },
		clienteLealtad: { findUnique: vi.fn(), upsert: vi.fn() },
		historialPuntos: { create: vi.fn() },
	};
	return { mockTx, mockPrismaExtras };
});

vi.mock("@/lib/prisma", () => ({
	prisma: {
		puntoDeVenta: { findFirst: vi.fn() },
		cliente: { findFirst: vi.fn() },
		listaPrecio: { findFirst: vi.fn() },
		producto: { findMany: vi.fn() },
		productoPlantilla: { findFirst: vi.fn() },
		turnoPuntoVenta: { findFirst: vi.fn(), create: vi.fn() },
		venta: { findUnique: vi.fn() },
		...mockPrismaExtras,
		$transaction: vi.fn((cb: any) => cb(mockTx)),
	},
}));

import { captureCurrentMoneySnapshot } from '@/features/reportes-financieros/lib/temporal-money-snapshot-capture';
import { getCurrentUser } from "@/lib/server-actions/get-current-user";
import { prisma } from "@/lib/prisma";
import { AuditLogService } from "@/lib/services/audit-log-service";
import { createVentaAction } from "@/features/ventas/actions";
import type { AuthenticatedUser } from "@/lib/auth-middleware";

/** Cajero sin permiso de override: solo puede registrar ventas. */
const cajeroUser: AuthenticatedUser = {
	userId: "user-cajero",
	name: "Cajero",
	email: "cajero@test.com",
	role: "regularUser",
	isActive: true,
	tenantId: "tenant-test",
	tenantRole: "dependiente",
	planFeatures: {
		"ventas-pos": true,
		"turnos-pos": true,
		facturacion: true,
		"ventas-factura": true,
	},
	permissions: new Set(["ventas.venta.registrar"]),
};

const managerUser: AuthenticatedUser = {
	...cajeroUser,
	userId: "user-manager",
	tenantRole: "manager",
	permissions: new Set(["ventas.venta.registrar", "ventas.precio.override"]),
};

const mockVenta = {
	ventaId: "venta-1",
	tenantId: "tenant-test",
	puntoDeVentaId: "pv-1",
	total: 0,
	cantidad: 0,
};

/**
 * @description Configura los mocks del camino feliz post-resolución
 *   (turno dado, stock disponible, kardex y FIFO mockeados).
 */
function mockHappyPath() {
	mockTx.venta.create.mockResolvedValue(mockVenta);
	mockTx.stockUbicacion.findUnique.mockResolvedValue({ cantidadDisponible: 10 });
	mockTx.producto.findUnique.mockResolvedValue({
		id: "prod-1",
		nombre: "Producto",
		stock: 10,
		almacenId: "alm-1",
		tenantId: "tenant-test",
		precioCosto: 400,
	});
	mockTx.producto.findUniqueOrThrow.mockResolvedValue({ tenantId: "tenant-test" });
	mockTx.serieFacturacion.findFirst.mockResolvedValue({
		serieId: "s-1",
		prefijo: "FV",
		consecutivo: 5,
	});
	mockTx.serieFacturacion.update.mockResolvedValue({
		serieId: "s-1",
		prefijo: "FV",
		consecutivo: 6,
	});
	mockTx.factura.create.mockResolvedValue({ idFactura: "fact-1" });
}

beforeEach(() => {
	vi.clearAllMocks();
		vi.mocked(prisma.turnoPuntoVenta.findFirst).mockResolvedValue({ id: "turno-1", puntoDeVentaId: "pv-1", estado: "ABIERTO" } as never);
	vi.mocked(prisma.productoPlantilla.findFirst).mockResolvedValue(null as any);
	vi.mocked(prisma.venta.findUnique).mockResolvedValue(mockVenta as any);
	// Defaults: PV sin lista, sin lista default, sin cliente, producto con precio base 500.
	vi.mocked(prisma.puntoDeVenta.findFirst).mockResolvedValue({
		pvId: "pv-1",
		listaPrecioId: null,
	} as any);
	vi.mocked(prisma.listaPrecio.findFirst).mockResolvedValue(null as any);
	vi.mocked(prisma.cliente.findFirst).mockResolvedValue(null);
	vi.mocked(prisma.producto.findMany).mockResolvedValue([
		{ id: "prod-1", nombre: "Producto", precioVenta: 500, precios: [] },
	] as any);
});

describe("integridad de precios en createVentaAction", () => {
	it("resuelve el precio por lista desde el producto variante seleccionado", async () => {
		vi.mocked(getCurrentUser).mockResolvedValue(cajeroUser);
		mockHappyPath();
		vi.mocked(prisma.puntoDeVenta.findFirst).mockResolvedValue({
			pvId: "pv-1",
			listaPrecioId: "lista-variantes",
		} as any);
		vi.mocked(prisma.producto.findMany).mockResolvedValue([
			{
				id: "variant-m-azul",
				nombre: "Camiseta (M / Azul)",
				precioVenta: 900,
				precios: [{ listaPrecioId: "lista-variantes", precio: 850 }],
			},
		] as any);

		const result = await createVentaAction({
			puntoDeVentaId: "pv-1",
			turnoId: "turno-1",
			metodoPago: "EFECTIVO", montoEfectivo: 1700,
			items: [{ productoId: "variant-m-azul", cantidad: 2, precioUnitario: 850 }],
		});

		expect(expectActionSuccess(result).data).toBeDefined();
		expect(captureCurrentMoneySnapshot).toHaveBeenCalledExactlyOnceWith(mockTx, expect.objectContaining({
			tenantId: 'tenant-test', kind: 'SALE', id: 'venta-1', saleId: 'venta-1',
			currency: 'CUP', scale: 2, totalMinor: '1700',
		}));
		expect(mockTx.venta.create).toHaveBeenCalledWith(expect.objectContaining({
			data: expect.objectContaining({
				items: { create: expect.arrayContaining([
					{ productoId: "variant-m-azul", cantidad: 2, precioUnitario: 850, total: 1700 },
				]) },
			}),
		}));
		expect(mockTx.stockUbicacion.updateMany).toHaveBeenCalledWith(expect.objectContaining({
			where: expect.objectContaining({ productoId: "variant-m-azul" }),
		}));
		expect(mockTx.stockMoveLine.upsert).toHaveBeenCalledWith(expect.objectContaining({
			create: expect.objectContaining({ productoId: "variant-m-azul", cantidad: -2 }),
		}));
	});

	it("rechaza la venta de una plantilla sin tocar venta ni stock", async () => {
		vi.mocked(getCurrentUser).mockResolvedValue(cajeroUser);
		vi.mocked(prisma.producto.findMany).mockResolvedValue([] as any);
		vi.mocked(prisma.productoPlantilla.findFirst).mockResolvedValue({ id: "template-1" } as any);

		const result = await createVentaAction({
			puntoDeVentaId: "pv-1",
			turnoId: "turno-1",
			items: [{ productoId: "template-1", cantidad: 1, precioUnitario: 500 }],
		});

		expect(result.success).toBe(false);
		expect(expectActionFailure(result).error?.code).toBe("PLANTILLA_NO_VENDIBLE");
		expect(mockTx.venta.create).not.toHaveBeenCalled();
		expect(mockTx.stockUbicacion.upsert).not.toHaveBeenCalled();
	});

	it("rechaza con PRICE_MISMATCH un precio manipulado si el usuario no tiene override", async () => {
		vi.mocked(getCurrentUser).mockResolvedValue(cajeroUser);

		const result = await createVentaAction({
			puntoDeVentaId: "pv-1",
			turnoId: "turno-1",
			items: [{ productoId: "prod-1", cantidad: 1, precioUnitario: 1 }],
		});

		expect(result.success).toBe(false);
		expect(expectActionFailure(result).error?.code).toBe("PRICE_MISMATCH");
		expect(expectActionFailure(result).error?.message).toContain("Producto");
		expect(mockTx.venta.create).not.toHaveBeenCalled();
		expect(mockTx.stockUbicacion.upsert).not.toHaveBeenCalled();
	});

	it("acepta la venta sin ruido cuando el precio coincide con el resuelto", async () => {
		vi.mocked(getCurrentUser).mockResolvedValue(cajeroUser);
		mockHappyPath();

		const result = await createVentaAction({
			puntoDeVentaId: "pv-1",
			turnoId: "turno-1",
			metodoPago: "EFECTIVO", montoEfectivo: 1000,
			items: [{ productoId: "prod-1", cantidad: 2, precioUnitario: 500 }],
		});

		expect(result.success).toBe(true);
		expect(mockTx.venta.create).toHaveBeenCalledWith(
			expect.objectContaining({
				data: expect.objectContaining({
					items: {
						create: [
							expect.objectContaining({ precioUnitario: 500, total: 1000 }),
						],
					},
				}),
			}),
		);
		expect(AuditLogService.logStrict).not.toHaveBeenCalled();
	});

	it.each([
		{ factor: "12", origen: 2, precioOrigen: 6000, stock: 24, precioBase: 500, total: 12000 },
		{ factor: "0.0000001", origen: 10_000_000, precioOrigen: 1, stock: 1, precioBase: 10_000_000, total: 10_000_000 },
	])("normaliza la unidad seleccionada con factor Decimal $factor", async ({
		factor, origen, precioOrigen, stock, precioBase, total,
	}) => {
		vi.mocked(getCurrentUser).mockResolvedValue({
			...cajeroUser,
			planFeatures: { ...cajeroUser.planFeatures, unidades: true },
		});
		mockHappyPath();
		mockTx.stockUbicacion.findUnique.mockResolvedValue({ cantidadDisponible: 30 });
		vi.mocked(prisma.producto.findMany).mockResolvedValue([{
			id: "prod-1",
			nombre: "Producto",
			precioVenta: precioBase,
			unidadId: "unit-each",
			unidad: {
				unidadId: "unit-each",
				tenantId: "tenant-test",
				nombre: "Unidad",
				simbolo: "u",
				dimension: "COUNT",
			},
			unidadesConversion: [{
				tenantId: "tenant-test",
				productoId: "prod-1",
				baseUnidadId: "unit-each",
				unidadId: "unit-box",
				factorAStock: new Prisma.Decimal(factor),
				unidad: {
					unidadId: "unit-box",
					tenantId: "tenant-test",
					nombre: "Caja",
					simbolo: "cj",
					dimension: "COUNT",
				},
			}],
			precios: [],
		}] as any);

		const result = await createVentaAction({
			puntoDeVentaId: "pv-1",
			turnoId: "turno-1",
			metodoPago: "EFECTIVO", montoEfectivo: total,
			items: [{ productoId: "prod-1", unidadId: "unit-box", cantidad: origen, precioUnitario: precioOrigen }],
		});

		expect(result.success, JSON.stringify(result)).toBe(true);
		expect(mockTx.venta.create).toHaveBeenCalledWith(expect.objectContaining({
			data: expect.objectContaining({
				cantidad: stock,
				items: { create: [expect.objectContaining({
					cantidad: stock,
					precioUnitario: precioBase,
					total,
					cantidadOrigen: origen,
					precioUnitarioOrigen: precioOrigen,
					factorAStockAplicado: factor,
					unidadBaseIdSnapshot: "unit-each",
				})] },
			}),
		}));
	});

	it("con ventas.precio.override acepta el precio enviado y lo audita", async () => {
		vi.mocked(getCurrentUser).mockResolvedValue(managerUser);
		mockHappyPath();

		const result = await createVentaAction({
			puntoDeVentaId: "pv-1",
			turnoId: "turno-1",
			metodoPago: "EFECTIVO", montoEfectivo: 450,
			items: [{ productoId: "prod-1", cantidad: 1, precioUnitario: 450 }],
		});

		expect(result.success).toBe(true);
		expect(mockTx.venta.create).toHaveBeenCalledWith(
			expect.objectContaining({
				data: expect.objectContaining({
					items: {
						create: [expect.objectContaining({ precioUnitario: 450 })],
					},
				}),
			}),
		);
		expect(AuditLogService.logStrict).toHaveBeenCalledWith(
			expect.objectContaining({
				entidad: "VENTA",
				detalles: expect.objectContaining({
					tipo: "PRICE_OVERRIDE",
					items: [
						expect.objectContaining({
							productoId: "prod-1",
							precioEsperado: 500,
							precioAplicado: 450,
						}),
					],
				}),
			}),
			expect.anything(),
		);
	});

	it("exige el precio de la lista del cliente aunque el POS mande el del PV", async () => {
		vi.mocked(getCurrentUser).mockResolvedValue(cajeroUser);
		vi.mocked(prisma.puntoDeVenta.findFirst).mockResolvedValue({
			pvId: "pv-1",
			listaPrecioId: "lista-pv",
		} as any);
		vi.mocked(prisma.cliente.findFirst).mockResolvedValue({
			clienteId: "cli-1",
			listaPrecioId: "lista-cliente",
		} as any);
		vi.mocked(prisma.producto.findMany).mockResolvedValue([
			{
				id: "prod-1",
				nombre: "Producto",
				precioVenta: 1000,
				precios: [
					{ listaPrecioId: "lista-pv", precio: 900 },
					{ listaPrecioId: "lista-cliente", precio: 800 },
				],
			},
		] as any);

		const result = await createVentaAction({
			puntoDeVentaId: "pv-1",
			turnoId: "turno-1",
			clienteId: "cli-1",
			items: [{ productoId: "prod-1", cantidad: 1, precioUnitario: 900 }],
		});

		expect(result.success).toBe(false);
		expect(expectActionFailure(result).error?.code).toBe("PRICE_MISMATCH");
		expect(mockTx.venta.create).not.toHaveBeenCalled();
	});

	it("aplica la lista default del tenant cuando el PV no tiene lista (LP-1.2)", async () => {
		vi.mocked(getCurrentUser).mockResolvedValue(cajeroUser);
		// PV sin lista; el tenant tiene una lista default con entrada 850.
		vi.mocked(prisma.listaPrecio.findFirst).mockResolvedValue({ id: "lista-default" } as any);
		vi.mocked(prisma.producto.findMany).mockResolvedValue([
			{
				id: "prod-1",
				nombre: "Producto",
				precioVenta: 1000,
				precios: [{ listaPrecioId: "lista-default", precio: 850 }],
			},
		] as any);

		// El precio base (1000) ya no es el vigente: la default manda.
		const conBase = await createVentaAction({
			puntoDeVentaId: "pv-1",
			turnoId: "turno-1",
			items: [{ productoId: "prod-1", cantidad: 1, precioUnitario: 1000 }],
		});
		expect(conBase.success).toBe(false);
  if (conBase.success) throw new Error("Expected action failure");
		expect(conBase.error?.code).toBe("PRICE_MISMATCH");

		// El precio de la lista default sí pasa.
		mockHappyPath();
		const conDefault = await createVentaAction({
			puntoDeVentaId: "pv-1",
			turnoId: "turno-1",
			metodoPago: "EFECTIVO", montoEfectivo: 850,
			items: [{ productoId: "prod-1", cantidad: 1, precioUnitario: 850 }],
		});
		expect(conDefault.success).toBe(true);
		expect(mockTx.venta.create).toHaveBeenCalledWith(
			expect.objectContaining({
				data: expect.objectContaining({
					items: {
						create: [expect.objectContaining({ precioUnitario: 850, total: 850 })],
					},
				}),
			}),
		);
	});

	it("la lista del cliente gana sobre la lista default del tenant", async () => {
		vi.mocked(getCurrentUser).mockResolvedValue(cajeroUser);
		vi.mocked(prisma.listaPrecio.findFirst).mockResolvedValue({ id: "lista-default" } as any);
		vi.mocked(prisma.cliente.findFirst).mockResolvedValue({
			clienteId: "cli-1",
			listaPrecioId: "lista-cliente",
		} as any);
		vi.mocked(prisma.producto.findMany).mockResolvedValue([
			{
				id: "prod-1",
				nombre: "Producto",
				precioVenta: 1000,
				precios: [
					{ listaPrecioId: "lista-default", precio: 850 },
					{ listaPrecioId: "lista-cliente", precio: 800 },
				],
			},
		] as any);

		// Mandar el precio de la default (850) se rechaza: el cliente manda (800).
		const conDefault = await createVentaAction({
			puntoDeVentaId: "pv-1",
			turnoId: "turno-1",
			clienteId: "cli-1",
			items: [{ productoId: "prod-1", cantidad: 1, precioUnitario: 850 }],
		});
		expect(conDefault.success).toBe(false);
  if (conDefault.success) throw new Error("Expected action failure");
		expect(conDefault.error?.code).toBe("PRICE_MISMATCH");
	});

	it("exige el precio base cuando no hay listas aplicables", async () => {
		vi.mocked(getCurrentUser).mockResolvedValue(cajeroUser);

		const result = await createVentaAction({
			puntoDeVentaId: "pv-1",
			turnoId: "turno-1",
			items: [{ productoId: "prod-1", cantidad: 1, precioUnitario: 499 }],
		});

		expect(result.success).toBe(false);
		expect(expectActionFailure(result).error?.code).toBe("PRICE_MISMATCH");
	});

	it("rechaza si el punto de venta no existe en el tenant", async () => {
		vi.mocked(getCurrentUser).mockResolvedValue(cajeroUser);
		vi.mocked(prisma.puntoDeVenta.findFirst).mockResolvedValue(null);

		const result = await createVentaAction({
			puntoDeVentaId: "pv-otro-tenant",
			turnoId: "turno-1",
			items: [{ productoId: "prod-1", cantidad: 1, precioUnitario: 500 }],
		});

		expect(result.success).toBe(false);
		expect(expectActionFailure(result).error?.code).toBe("NOT_FOUND");
		expect(mockTx.venta.create).not.toHaveBeenCalled();
	});

	it("rechaza si el producto no existe en el tenant", async () => {
		vi.mocked(getCurrentUser).mockResolvedValue(cajeroUser);
		vi.mocked(prisma.producto.findMany).mockResolvedValue([] as any);

		const result = await createVentaAction({
			puntoDeVentaId: "pv-1",
			turnoId: "turno-1",
			items: [{ productoId: "prod-1", cantidad: 1, precioUnitario: 500 }],
		});

		expect(result.success).toBe(false);
		expect(expectActionFailure(result).error?.code).toBe("NOT_FOUND");
	});

	it("rechaza si el cliente no existe en el tenant (cross-tenant)", async () => {
		vi.mocked(getCurrentUser).mockResolvedValue(cajeroUser);
		vi.mocked(prisma.cliente.findFirst).mockResolvedValue(null);
		mockHappyPath();

		const result = await createVentaAction({
			puntoDeVentaId: "pv-1",
			turnoId: "turno-1",
			clienteId: "cli-de-otro-tenant",
			items: [{ productoId: "prod-1", cantidad: 1, precioUnitario: 500 }],
		});

		expect(result.success).toBe(false);
		expect(expectActionFailure(result).error?.code).toBe("NOT_FOUND");
		expect(mockTx.venta.create).not.toHaveBeenCalled();
	});
});
