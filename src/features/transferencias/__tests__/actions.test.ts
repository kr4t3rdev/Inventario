/**
 * @description Tests unitarios para Server Actions de transferencias.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { expectActionFailure, expectActionSuccess } from "@/test/action-response";

vi.mock("@/lib/server-actions/get-current-user");
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/notificaciones-utils", () => ({
	notificarTransferencia: vi.fn(),
}));
vi.mock("@/lib/services/stock-ubicacion-service", () => ({
	upsertStockUbicacion: vi.fn(),
}));

const mockTx = {
	transferencia: {
		create: vi.fn(),
		update: vi.fn(),
		updateMany: vi.fn(),
		findUnique: vi.fn(),
		count: vi.fn(),
	},
	producto: { update: vi.fn() },
	stockMoveLine: {
		upsert: vi.fn(),
		findMany: vi.fn().mockResolvedValue([]),
		count: vi.fn(),
		aggregate: vi.fn(),
	},
};

vi.mock("@/lib/prisma", () => ({
	prisma: {
		transferencia: {
			findMany: vi.fn(),
			findFirst: vi.fn(),
			findUnique: vi.fn(),
			create: vi.fn(),
			count: vi.fn(),
			aggregate: vi.fn(),
		},
		producto: { findUnique: vi.fn() },
		stockUbicacion: { findUnique: vi.fn() },
		almacen: { findUnique: vi.fn(), findFirst: vi.fn() },
		puntoDeVenta: { findUnique: vi.fn(), findFirst: vi.fn() },
		ventaItem: { aggregate: vi.fn() },
		venta: { aggregate: vi.fn() },
		$transaction: vi.fn((cb: any) => cb(mockTx)),
	},
}));

import { getCurrentUser } from "@/lib/server-actions/get-current-user";
import { ActionError } from "@/lib/server-actions";
import { upsertStockUbicacion } from "@/lib/services/stock-ubicacion-service";
import { prisma } from "@/lib/prisma";
import {
	getTransferenciasAction,
	getTransferenciaByIdAction,
	createTransferenciaAction,
	updateTransferenciaAction,
	deleteTransferenciaAction,
	completarTransferenciaAction,
	aprobarTransferenciaAction,
	rechazarTransferenciaAction,
	despacharTransferenciaAction,
} from "@/features/transferencias/actions";
import { calcularAporteRecibido } from "@/features/transferencias/lib/stock-pv";
import type { AuthenticatedUser } from "@/lib/auth-middleware";

const mockUser: AuthenticatedUser = {
	userId: "user-1",
	name: "Test",
	email: "test@test.com",
	role: "admin",
	isActive: true,
	tenantId: "tenant-test",
	tenantRole: "manager",
};

function mockCurrentTransfer(overrides: Record<string, unknown> = {}) {
	mockTx.transferencia.findUnique.mockResolvedValueOnce({
		transferenciaId: "tr-1",
		tenantId: "tenant-test",
		deletedAt: null,
		estado: "PENDIENTE",
		productoId: "prod-1",
		cantidad: 5,
		origenId: "alm-1",
		destinoId: "alm-2",
		puntoDeVentaOrigenId: null,
		puntoDeVentaDestinoId: null,
		...overrides,
	} as any);
}

describe("Transferencias Server Actions", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		vi.mocked(upsertStockUbicacion).mockReset();
		mockTx.transferencia.updateMany.mockResolvedValue({ count: 1 });
	});

	describe("getTransferenciasAction", () => {
		it("retorna lista paginada", async () => {
			vi.mocked(getCurrentUser).mockResolvedValue(mockUser);
			vi.mocked(prisma.transferencia.findMany).mockResolvedValue([]);
			vi.mocked(prisma.transferencia.count).mockResolvedValue(0);

			const result = await getTransferenciasAction({ page: 1, limit: 10 });

			expect(result.success).toBe(true);
			expect(expectActionSuccess(result).data!.pagination.total).toBe(0);
			expect(prisma.transferencia.count).toHaveBeenCalledWith({
				where: { tenantId: "tenant-test", deletedAt: null },
			});
		});
	});

	describe("getTransferenciaByIdAction", () => {
		it("retorna transferencia por ID", async () => {
			vi.mocked(getCurrentUser).mockResolvedValue(mockUser);
			vi.mocked(prisma.transferencia.findFirst).mockResolvedValue({
				transferenciaId: "tr-1",
			} as any);
			const result = await getTransferenciaByIdAction("tr-1");
			expect(result.success).toBe(true);
		});

		it("retorna NOT_FOUND si no existe", async () => {
			vi.mocked(getCurrentUser).mockResolvedValue(mockUser);
			vi.mocked(prisma.transferencia.findFirst).mockResolvedValue(null);
			const result = await getTransferenciaByIdAction("tr-noexiste");
			expect(result.success).toBe(false);
			expect(expectActionFailure(result).error!.code).toBe("NOT_FOUND");
		});
	});

	describe("createTransferenciaAction", () => {
		it("crea transferencia exitosamente", async () => {
			vi.mocked(getCurrentUser).mockResolvedValue(mockUser);
			vi.mocked(prisma.producto.findUnique).mockResolvedValue({
				id: "prod-1",
				nombre: "Test",
				stock: 100,
				precioCosto: 1000,
				tenantId: "tenant-test",
			} as any);
			vi.mocked(prisma.stockUbicacion.findUnique).mockResolvedValue({
				cantidadDisponible: 100,
			} as any);
			vi.mocked(prisma.almacen.findFirst).mockResolvedValue({
				almacenId: "alm-1",
				nombre: "Almacén 1",
			} as any);
			vi.mocked(prisma.puntoDeVenta.findFirst).mockResolvedValue({
				pvId: "pv-1",
				nombre: "PV 1",
			} as any);
			mockTx.transferencia.count.mockResolvedValue(0);
			mockTx.transferencia.create.mockResolvedValue({
				transferenciaId: "tr-1",
			});
			mockTx.stockMoveLine.upsert.mockResolvedValue({
				id: "move-1",
			});

			const result = await createTransferenciaAction({
				productos: [{ productoId: "prod-1", cantidad: 5 }],
				tipoOrigen: "almacen",
				origenId: "alm-1",
				tipoDestino: "punto_venta",
				destinoId: "pv-1",
			});

			expect(result.success).toBe(true);
			expect(mockTx.transferencia.create).toHaveBeenCalledWith({
				data: expect.objectContaining({
					tenantId: "tenant-test",
					productoId: "prod-1",
					cantidad: 5,
					origenId: "alm-1",
					puntoDeVentaDestinoId: "pv-1",
				}),
			});
			expect(mockTx.producto.update).not.toHaveBeenCalled();
			expect(mockTx.stockMoveLine.upsert).toHaveBeenCalledTimes(2);
			expect(mockTx.stockMoveLine.upsert).toHaveBeenNthCalledWith(1,
				expect.objectContaining({
					where: { eventoKey: expect.objectContaining({ secuencia: "SALIDA-0" }) },
					create: expect.objectContaining({
						tipoOrigen: "TRANSFERENCIA",
						origenId: "tr-1",
						cantidad: -5,
						ubicacionId: "alm-1",
					}),
					update: {},
				}),
			);
			expect(mockTx.stockMoveLine.upsert).toHaveBeenNthCalledWith(2,
				expect.objectContaining({
					where: { eventoKey: expect.objectContaining({ secuencia: "ENTRADA-0" }) },
					create: expect.objectContaining({ cantidad: 5, ubicacionId: "pv-1" }),
				}),
			);
		});

		it("rechaza origen=destino", async () => {
			vi.mocked(getCurrentUser).mockResolvedValue(mockUser);
			const result = await createTransferenciaAction({
				productos: [{ productoId: "prod-1", cantidad: 1 }],
				tipoOrigen: "almacen",
				origenId: "alm-1",
				tipoDestino: "almacen",
				destinoId: "alm-1",
			});
			expect(result.success).toBe(false);
		});

		it("rechaza stock insuficiente", async () => {
			vi.mocked(getCurrentUser).mockResolvedValue(mockUser);
			vi.mocked(prisma.producto.findUnique).mockResolvedValue({
				id: "prod-1",
				nombre: "Test",
				stock: 2,
				precioCosto: 1000,
				tenantId: "tenant-test",
			} as any);
			vi.mocked(prisma.stockUbicacion.findUnique).mockResolvedValue({
				cantidadDisponible: 2,
			} as any);
			vi.mocked(prisma.almacen.findFirst).mockResolvedValue({
				almacenId: "alm-1",
				nombre: "Almacén 1",
			} as any);
			vi.mocked(prisma.puntoDeVenta.findFirst).mockResolvedValue({
				pvId: "pv-1",
				nombre: "PV 1",
			} as any);

			const result = await createTransferenciaAction({
				productos: [{ productoId: "prod-1", cantidad: 5 }],
				tipoOrigen: "almacen",
				origenId: "alm-1",
				tipoDestino: "punto_venta",
				destinoId: "pv-1",
			});

			expect(result.success).toBe(false);
			expect(expectActionFailure(result).error!.code).toBe("STOCK_INSUFICIENTE");
		});

		it("(RETIRE LEGACY) valida origen almacén con StockUbicacion y no con producto.stock", async () => {
			vi.mocked(getCurrentUser).mockResolvedValue(mockUser);
			vi.mocked(prisma.producto.findUnique).mockResolvedValue({
				id: "prod-1",
				nombre: "Test",
				stock: 0,
				almacenId: "alm-1",
				precioCosto: 1000,
				tenantId: "tenant-test",
			} as any);
			vi.mocked(prisma.stockUbicacion.findUnique).mockResolvedValue({
				cantidadDisponible: 8,
			} as any);
			vi.mocked(prisma.almacen.findFirst).mockResolvedValue({
				almacenId: "alm-1",
				nombre: "Almacén 1",
			} as any);
			vi.mocked(prisma.puntoDeVenta.findFirst).mockResolvedValue({
				pvId: "pv-1",
				nombre: "PV 1",
			} as any);
			mockTx.transferencia.count.mockResolvedValue(0);
			mockTx.transferencia.create.mockResolvedValue({
				transferenciaId: "tr-1",
			});

			const result = await createTransferenciaAction({
				productos: [{ productoId: "prod-1", cantidad: 5 }],
				tipoOrigen: "almacen",
				origenId: "alm-1",
				tipoDestino: "punto_venta",
				destinoId: "pv-1",
			});

			expect(result.success).toBe(true);
			expect(prisma.stockUbicacion.findUnique).toHaveBeenCalledWith({
				where: {
					productoId_tipoUbicacion_ubicacionId: {
						productoId: "prod-1",
						tipoUbicacion: "almacen",
						ubicacionId: "alm-1",
					},
				},
				select: { cantidadDisponible: true },
			});
		});
	});

	describe("getStockDisponibleEnPuntoVenta (BUG-3 + PARCIAL vía createTransferenciaAction)", () => {
		const baseInput = {
			productos: [{ productoId: "prod-1", cantidad: 3 }],
			tipoOrigen: "punto_venta" as const,
			origenId: "pv-1",
			tipoDestino: "almacen" as const,
			destinoId: "alm-2",
		};

		// Construye una fila del agregado de stock del PV.
		const fila = (estado: string, cantidad: number, cantidadRecibida: number | null) => ({
			estado,
			cantidad,
			cantidadRecibida,
		});

		beforeEach(() => {
			vi.mocked(getCurrentUser).mockResolvedValue(mockUser);
			vi.mocked(prisma.producto.findUnique).mockResolvedValue({
				id: "prod-1",
				nombre: "Test",
				stock: 100,
				precioCosto: 1000,
				tenantId: "tenant-test",
			} as any);
			vi.mocked(prisma.puntoDeVenta.findFirst).mockResolvedValue({
				pvId: "pv-1",
				nombre: "PV 1",
			} as any);
			vi.mocked(prisma.almacen.findFirst).mockResolvedValue({
				almacenId: "alm-2",
				nombre: "Almacén 2",
			} as any);
			vi.mocked(prisma.transferencia.findMany).mockResolvedValue([] as any);
			vi.mocked(prisma.ventaItem.aggregate).mockResolvedValue({
				_sum: { cantidad: 0 },
			} as any);
			vi.mocked(prisma.venta.aggregate).mockResolvedValue({
				_sum: { cantidad: 0 },
			} as any);
			mockTx.transferencia.count.mockResolvedValue(0);
			mockTx.transferencia.create.mockResolvedValue({ transferenciaId: "tr-1" });
			mockTx.stockMoveLine.upsert.mockResolvedValue({ id: "move-1" });
		});

		it("excluye canceladas/rechazadas y eliminadas de las consultas de stock", async () => {
			await createTransferenciaAction(baseInput);

			expect(prisma.transferencia.findMany).toHaveBeenCalledWith(
				expect.objectContaining({
					where: expect.objectContaining({
						productoId: "prod-1",
						puntoDeVentaDestinoId: "pv-1",
						deletedAt: null,
						estado: { notIn: ["CANCELADA", "RECHAZADA"] },
					}),
					select: expect.objectContaining({ cantidadRecibida: true }),
				}),
			);
			expect(prisma.transferencia.findMany).toHaveBeenCalledWith(
				expect.objectContaining({
					where: expect.objectContaining({
						productoId: "prod-1",
						puntoDeVentaOrigenId: "pv-1",
						deletedAt: null,
						estado: { notIn: ["CANCELADA", "RECHAZADA"] },
					}),
					select: expect.objectContaining({ estado: true }),
				}),
			);
			// Complemento del BUG-3: las ventas anuladas tampoco descuentan stock.
			expect(prisma.ventaItem.aggregate).toHaveBeenCalledWith(
				expect.objectContaining({
					where: expect.objectContaining({
						venta: expect.objectContaining({
							deletedAt: null,
							estado: { not: "ANULADA" },
						}),
					}),
				}),
			);
			expect(prisma.venta.aggregate).toHaveBeenCalledWith(
				expect.objectContaining({
					where: expect.objectContaining({
						deletedAt: null,
						estado: { not: "ANULADA" },
					}),
				}),
			);
		});

		it("una PARCIAL solo descuenta lo recibido, no lo enviado", async () => {
			// Hacia pv-1 entró una COMPLETADA de 7; de pv-1 salió una PARCIAL
			// de 10 con solo 4 recibidas → disponible = 7 - 4 = 3 (pedida 3).
			vi.mocked(prisma.transferencia.findMany)
				.mockResolvedValueOnce([fila("COMPLETADA", 7, 7)] as never)
				.mockResolvedValueOnce([fila("PARCIAL", 10, 4)] as never);

			const result = await createTransferenciaAction(baseInput);

			expect(result.success).toBe(true);
		});

		it("una EN_TRANSITO sin recepción no ha movido stock del PV", async () => {
			// Hacia pv-1 entró una COMPLETADA de 3; salió una EN_TRANSITO de 10
			// sin recepciones → el stock aún no salió → disponible = 3 (pedida 3).
			vi.mocked(prisma.transferencia.findMany)
				.mockResolvedValueOnce([fila("COMPLETADA", 3, 3)] as never)
				.mockResolvedValueOnce([fila("EN_TRANSITO", 10, null)] as never);

			const result = await createTransferenciaAction(baseInput);

			expect(result.success).toBe(true);
		});

		it("una COMPLETADA de creación directa sin cantidadRecibida aporta su cantidad", async () => {
			// Legado: la creación directa COMPLETADA deja cantidadRecibida en
			// null pero movió todo el stock → aporta cantidad (13 - 10 = 3, pedida 3).
			vi.mocked(prisma.transferencia.findMany)
				.mockResolvedValueOnce([fila("COMPLETADA", 13, null)] as never)
				.mockResolvedValueOnce([fila("COMPLETADA", 10, null)] as never);

			const result = await createTransferenciaAction(baseInput);

			expect(result.success).toBe(true);
		});

		it("rechaza cuando lo recibido acumulado excede el disponible", async () => {
			// Hacia pv-1 entraron 2; salió una PARCIAL con 4 recibidas de 10
			// → disponible = 2 - 4 = -2 < 3 pedidas.
			vi.mocked(prisma.transferencia.findMany)
				.mockResolvedValueOnce([fila("COMPLETADA", 2, 2)] as never)
				.mockResolvedValueOnce([fila("PARCIAL", 10, 4)] as never);

			const result = await createTransferenciaAction(baseInput);

			expect(result.success).toBe(false);
			expect(expectActionFailure(result).error?.code).toBe("STOCK_INSUFICIENTE");
		});
	});

	describe("completarTransferenciaAction – permisos", () => {
		it("exige el permiso inventario.transferencias.gestionar para completar", async () => {
			const sinPermiso: AuthenticatedUser = {
				...mockUser,
				role: "regularUser",
				tenantRole: "manager",
				permissions: new Set(["inventario.otros"]),
			};
			vi.mocked(getCurrentUser).mockResolvedValue(sinPermiso);

			const result = await completarTransferenciaAction({ transferenciaId: "tr-1" });

			expect(result.success).toBe(false);
			if (!result.success) {
				expect(result.error?.code).toBe("FORBIDDEN");
			}
			expect(prisma.transferencia.findFirst).not.toHaveBeenCalled();
		});

		it("permite completar a un dependiente (rol con permiso gestionar)", async () => {
			const dependiente: AuthenticatedUser = {
				...mockUser,
				role: "regularUser",
				tenantRole: "dependiente",
			};
			vi.mocked(getCurrentUser).mockResolvedValue(dependiente);
			vi.mocked(prisma.transferencia.findFirst).mockResolvedValue({
				transferenciaId: "tr-1",
				estado: "APROBADA",
				cantidad: 5,
				origenId: "alm-1",
				destinoId: null,
				productoId: "prod-1",
				puntoDeVentaOrigenId: null,
				puntoDeVentaDestinoId: "pv-2",
				tenantId: "tenant-test",
				deletedAt: null,
				producto: {
					id: "prod-1",
					nombre: "Test",
					stock: 100,
					precioCosto: 1000,
					tenantId: "tenant-test",
				} as any,
			} as any);

			const result = await completarTransferenciaAction({ transferenciaId: "tr-1" });

			expect(result.success).toBe(true);
		});
	});

	describe("completarTransferenciaAction", () => {
		it("completa transferencia y mueve stock en StockUbicacion", async () => {
			vi.mocked(getCurrentUser).mockResolvedValue(mockUser);
			vi.mocked(prisma.transferencia.findFirst).mockResolvedValue({
				transferenciaId: "tr-1",
				estado: "APROBADA",
				cantidad: 5,
				origenId: "alm-1",
				destinoId: null,
				productoId: "prod-1",
				puntoDeVentaOrigenId: null,
				puntoDeVentaDestinoId: "pv-2",
				tenantId: "tenant-test",
				deletedAt: null,
				producto: {
					id: "prod-1",
					nombre: "Test",
					stock: 100,
					precioCosto: 1000,
					tenantId: "tenant-test",
				} as any,
			} as any);

			const result = await completarTransferenciaAction({
				transferenciaId: "tr-1",
			});

			expect(result.success).toBe(true);
			expect(mockTx.producto.update).not.toHaveBeenCalled();

			// Verifica que upsertStockUbicacion se llamó para descontar del origen
			const { upsertStockUbicacion } = await import(
				"@/lib/services/stock-ubicacion-service"
			);
			expect(upsertStockUbicacion).toHaveBeenCalledWith(
				mockTx,
				expect.objectContaining({
					productoId: "prod-1",
					tipoUbicacion: "almacen",
					ubicacionId: "alm-1",
					modo: "increment",
					delta: -5,
				}),
			);

			// Verifica que upsertStockUbicacion se llamó para sumar al destino
			expect(upsertStockUbicacion).toHaveBeenCalledWith(
				mockTx,
				expect.objectContaining({
					productoId: "prod-1",
					tipoUbicacion: "punto_venta",
					ubicacionId: "pv-2",
					modo: "increment",
					delta: 5,
				}),
			);
		});

		it("protege completar contra una carrera con eliminación y no mueve stock", async () => {
			vi.mocked(getCurrentUser).mockResolvedValue(mockUser);
			vi.mocked(prisma.transferencia.findFirst).mockResolvedValue({
				transferenciaId: "tr-1",
				estado: "APROBADA",
				cantidad: 5,
				origenId: "alm-1",
				destinoId: "alm-2",
				productoId: "prod-1",
				tenantId: "tenant-test",
				deletedAt: null,
			} as any);
			mockTx.transferencia.updateMany.mockResolvedValueOnce({ count: 0 });
			mockTx.transferencia.findUnique.mockResolvedValueOnce({
				transferenciaId: "tr-1",
				tenantId: "tenant-test",
				deletedAt: new Date(),
				estado: "CANCELADA",
			} as any);

			const result = await completarTransferenciaAction({
				transferenciaId: "tr-1",
			});

			expect(result.success).toBe(false);
			expect(expectActionFailure(result).error?.code).toBe("CONFLICT");
		const { upsertStockUbicacion } = await import(
				"@/lib/services/stock-ubicacion-service"
			);
			expect(upsertStockUbicacion).not.toHaveBeenCalled();
		});
	});

	describe("updateTransferenciaAction", () => {
		it("actualiza cantidad y ajusta StockUbicacion", async () => {
			/**
			 * Fase 3: updateTransferenciaAction debe revertir el movimiento
			 * anterior sobre StockUbicacion y aplicar el nuevo.
			 */
			vi.mocked(getCurrentUser).mockResolvedValue(mockUser);
			vi.mocked(prisma.transferencia.findFirst).mockResolvedValue({
				transferenciaId: "tr-1",
				cantidad: 3,
				estado: "COMPLETADA",
				origenId: "alm-1",
				destinoId: null,
				productoId: "prod-1",
				puntoDeVentaOrigenId: null,
				puntoDeVentaDestinoId: "pv-2",
				tenantId: "tenant-test",
				deletedAt: null,
			} as any);
			mockTx.transferencia.update.mockResolvedValue({
				transferenciaId: "tr-1",
				cantidad: 5,
			});

			const result = await updateTransferenciaAction({
				transferenciaId: "tr-1",
				productoId: "prod-1",
				cantidad: 5,
				tipoOrigen: "almacen",
				origenId: "alm-1",
				tipoDestino: "punto_venta",
				destinoId: "pv-2",
			});

			expect(result.success).toBe(true);

			const { upsertStockUbicacion } = await import(
				"@/lib/services/stock-ubicacion-service"
			);

			// Fase 3: ahora hace revert+apply (4 llamadas) en vez de delta neto (2 llamadas)
			// 1. Revertir old origen (almacén): devolver lo que salió
			expect(upsertStockUbicacion).toHaveBeenCalledWith(
				mockTx,
				expect.objectContaining({
					productoId: "prod-1",
					tipoUbicacion: "almacen",
					ubicacionId: "alm-1",
					delta: 3,
				}),
			);
			// 2. Aplicar nuevo origen (almacén): sacar nueva cantidad
			expect(upsertStockUbicacion).toHaveBeenCalledWith(
				mockTx,
				expect.objectContaining({
					productoId: "prod-1",
					tipoUbicacion: "almacen",
					ubicacionId: "alm-1",
					delta: -5,
				}),
			);
			// 3. Revertir old destino (PV): quitar lo que llegó
			expect(upsertStockUbicacion).toHaveBeenCalledWith(
				mockTx,
				expect.objectContaining({
					productoId: "prod-1",
					tipoUbicacion: "punto_venta",
					ubicacionId: "pv-2",
					delta: -3,
				}),
			);
			// 4. Aplicar nuevo destino (PV): poner nueva cantidad
			expect(upsertStockUbicacion).toHaveBeenCalledWith(
				mockTx,
				expect.objectContaining({
					productoId: "prod-1",
					tipoUbicacion: "punto_venta",
					ubicacionId: "pv-2",
					delta: 5,
				}),
			);

			expect(mockTx.producto.update).not.toHaveBeenCalled();
		});

		it("actualiza transferencia PENDIENTE sin tocar stock", async () => {
			vi.mocked(getCurrentUser).mockResolvedValue(mockUser);
			vi.mocked(prisma.transferencia.findFirst).mockResolvedValue({
				transferenciaId: "tr-1",
				cantidad: 3,
				estado: "PENDIENTE",
				origenId: "alm-1",
				destinoId: null,
				productoId: "prod-1",
				puntoDeVentaOrigenId: null,
				puntoDeVentaDestinoId: "pv-2",
				tenantId: "tenant-test",
				deletedAt: null,
			} as any);
			mockTx.transferencia.update.mockResolvedValue({
				transferenciaId: "tr-1",
				cantidad: 5,
			});
			mockTx.transferencia.findUnique.mockResolvedValue({
				transferenciaId: "tr-1",
				cantidad: 5,
			});

			const result = await updateTransferenciaAction({
				transferenciaId: "tr-1",
				productoId: "prod-1",
				cantidad: 5,
				tipoOrigen: "almacen",
				origenId: "alm-1",
				tipoDestino: "punto_venta",
				destinoId: "pv-2",
			});

			expect(result.success).toBe(true);
			const { upsertStockUbicacion } = await import(
				"@/lib/services/stock-ubicacion-service"
			);
			expect(upsertStockUbicacion).not.toHaveBeenCalled();
		});
	});

	it("no-op: retorna Sin cambios si origen, destino y cantidad son iguales", async () => {
		vi.mocked(getCurrentUser).mockResolvedValue(mockUser);
		vi.mocked(prisma.transferencia.findFirst).mockResolvedValue({
			transferenciaId: "tr-1",
			cantidad: 5,
			estado: "COMPLETADA",
			origenId: "alm-1",
			destinoId: null,
			productoId: "prod-1",
			puntoDeVentaOrigenId: null,
			puntoDeVentaDestinoId: "pv-2",
			tenantId: "tenant-test",
			deletedAt: null,
		} as any);
		// findUnique se llama en el early-return de no-op
		vi.mocked(prisma.transferencia.findUnique).mockResolvedValue({
			transferenciaId: "tr-1",
			cantidad: 5,
		} as any);

		const result = await updateTransferenciaAction({
			transferenciaId: "tr-1",
			productoId: "prod-1",
			cantidad: 5,
			tipoOrigen: "almacen",
			origenId: "alm-1",
			tipoDestino: "punto_venta",
			destinoId: "pv-2",
		});

		expect(result.success).toBe(true);
		expect(expectActionSuccess(result).data?.message).toBe("Sin cambios");
	});

	it("cambio de destino sin cambio de cantidad sincroniza StockUbicacion", async () => {
		vi.mocked(getCurrentUser).mockResolvedValue(mockUser);
		// Old: PV-X, New: PV-Y, misma cantidad
		vi.mocked(prisma.transferencia.findFirst).mockResolvedValue({
			transferenciaId: "tr-1",
			cantidad: 5,
			estado: "COMPLETADA",
			origenId: null,
			destinoId: null,
			productoId: "prod-1",
			puntoDeVentaOrigenId: "pv-x",
			puntoDeVentaDestinoId: "pv-y",
			tenantId: "tenant-test",
			deletedAt: null,
		} as any);
		mockTx.transferencia.update.mockResolvedValue({
			transferenciaId: "tr-1",
			cantidad: 5,
		});

		const result = await updateTransferenciaAction({
			transferenciaId: "tr-1",
			productoId: "prod-1",
			cantidad: 5,
			tipoOrigen: "punto_venta",
			origenId: "pv-x",
			tipoDestino: "punto_venta",
			destinoId: "pv-z",
		});

		expect(result.success).toBe(true);

		const { upsertStockUbicacion } = await import(
			"@/lib/services/stock-ubicacion-service"
		);

		// Solo destino cambió (PV-Y → PV-Z)
		// Revertir old destino (PV-Y: -5)
		expect(upsertStockUbicacion).toHaveBeenCalledWith(
			mockTx,
			expect.objectContaining({
				tipoUbicacion: "punto_venta",
				ubicacionId: "pv-y",
				delta: -5,
			}),
		);
		// Aplicar new destino (PV-Z: +5)
		expect(upsertStockUbicacion).toHaveBeenCalledWith(
			mockTx,
			expect.objectContaining({
				tipoUbicacion: "punto_venta",
				ubicacionId: "pv-z",
				delta: 5,
			}),
		);
		// Origen no cambió, no se revierte/aplica
		expect(upsertStockUbicacion).toHaveBeenCalledTimes(2);
	});

	it("cambio de tipo origen (almacén→PV) revierte y aplica correctamente", async () => {
		vi.mocked(getCurrentUser).mockResolvedValue(mockUser);
		vi.mocked(prisma.transferencia.findFirst).mockResolvedValue({
			transferenciaId: "tr-1",
			cantidad: 3,
			estado: "COMPLETADA",
			origenId: "alm-1",
			destinoId: null,
			productoId: "prod-1",
			puntoDeVentaOrigenId: null,
			puntoDeVentaDestinoId: "pv-2",
			tenantId: "tenant-test",
			deletedAt: null,
		} as any);
		mockTx.transferencia.update.mockResolvedValue({
			transferenciaId: "tr-1",
			cantidad: 3,
		});

		const result = await updateTransferenciaAction({
			transferenciaId: "tr-1",
			productoId: "prod-1",
			cantidad: 3,
			tipoOrigen: "punto_venta",
			origenId: "pv-nuevo",
			tipoDestino: "punto_venta",
			destinoId: "pv-2",
		});

		expect(result.success).toBe(true);

		const { upsertStockUbicacion } = await import(
			"@/lib/services/stock-ubicacion-service"
		);

		// Origen cambió de almacén a PV: revert old (alm-1: +3), apply new (PV-nuevo: -3)
		expect(upsertStockUbicacion).toHaveBeenCalledWith(
			mockTx,
			expect.objectContaining({
				tipoUbicacion: "almacen",
				ubicacionId: "alm-1",
				delta: 3,
			}),
		);
		expect(upsertStockUbicacion).toHaveBeenCalledWith(
			mockTx,
			expect.objectContaining({
				tipoUbicacion: "punto_venta",
				ubicacionId: "pv-nuevo",
				delta: -3,
			}),
		);
		// Destino no cambió (PV-2), igual se revierte/aplica porque cantidad no cambió
		// (cantidadCambio = false, pero destinoCambio = false — se salta todas)
		// Esperamos: 2 de origen + 2 de destino (revert+apply al mismo destino)
		// Destino: misma ubicación, misma cantidad → no debería hacer nada
		// Solo origen cambió → 2 llamadas para origen, 0 para destino
		expect(upsertStockUbicacion).toHaveBeenCalledTimes(2);
	});

	it("cambio de productoId revierte StockUbicacion del producto anterior", async () => {
		vi.mocked(getCurrentUser).mockResolvedValue(mockUser);
		// Old: prod-A desde almacén a PV, New: prod-B misma ruta
		vi.mocked(prisma.transferencia.findFirst).mockResolvedValue({
			transferenciaId: "tr-1",
			productoId: "prod-A",
			cantidad: 5,
			estado: "COMPLETADA",
			origenId: "alm-1",
			destinoId: null,
			puntoDeVentaOrigenId: null,
			puntoDeVentaDestinoId: "pv-2",
			tenantId: "tenant-test",
			deletedAt: null,
		} as any);
		mockTx.transferencia.update.mockResolvedValue({
			transferenciaId: "tr-1",
			cantidad: 5,
		});

		const result = await updateTransferenciaAction({
			transferenciaId: "tr-1",
			productoId: "prod-B",
			cantidad: 5,
			tipoOrigen: "almacen",
			origenId: "alm-1",
			tipoDestino: "punto_venta",
			destinoId: "pv-2",
		});

		expect(result.success).toBe(true);

		const { upsertStockUbicacion } = await import(
			"@/lib/services/stock-ubicacion-service"
		);

		// Revierte prod-A: origen alm-1 +5, destino pv-2 -5
		expect(upsertStockUbicacion).toHaveBeenCalledWith(
			mockTx,
			expect.objectContaining({
				productoId: "prod-A",
				tipoUbicacion: "almacen",
				ubicacionId: "alm-1",
				delta: 5,
			}),
		);
		expect(upsertStockUbicacion).toHaveBeenCalledWith(
			mockTx,
			expect.objectContaining({
				productoId: "prod-A",
				tipoUbicacion: "punto_venta",
				ubicacionId: "pv-2",
				delta: -5,
			}),
		);
		// Aplica prod-B: origen alm-1 -5, destino pv-2 +5
		expect(upsertStockUbicacion).toHaveBeenCalledWith(
			mockTx,
			expect.objectContaining({
				productoId: "prod-B",
				tipoUbicacion: "almacen",
				ubicacionId: "alm-1",
				delta: -5,
			}),
		);
		expect(upsertStockUbicacion).toHaveBeenCalledWith(
			mockTx,
			expect.objectContaining({
				productoId: "prod-B",
				tipoUbicacion: "punto_venta",
				ubicacionId: "pv-2",
				delta: 5,
			}),
		);

		expect(mockTx.producto.update).not.toHaveBeenCalled();
	});

	describe("deleteTransferenciaAction", () => {
		it("trata una transferencia ya eliminada como éxito idempotente", async () => {
			vi.mocked(getCurrentUser).mockResolvedValue(mockUser);
			vi.mocked(prisma.transferencia.findFirst).mockResolvedValue({
				transferenciaId: "tr-1",
				estado: "CANCELADA",
				cantidad: 5,
				productoId: "prod-1",
				tenantId: "tenant-test",
				deletedAt: new Date("2026-01-01T00:00:00.000Z"),
			} as any);

			const result = await deleteTransferenciaAction("tr-1");

			expect(result.success).toBe(true);
			expect(expectActionSuccess(result).data?.message).toBe("Transferencia ya cancelada");
			expect(mockTx.transferencia.updateMany).not.toHaveBeenCalled();
			const { upsertStockUbicacion } = await import(
				"@/lib/services/stock-ubicacion-service"
			);
			expect(upsertStockUbicacion).not.toHaveBeenCalled();
		});

		it("mantiene el alcance por tenant al reclamar la eliminación", async () => {
			vi.mocked(getCurrentUser).mockResolvedValue(mockUser);
			vi.mocked(prisma.transferencia.findFirst).mockResolvedValue({
				transferenciaId: "tr-1",
				estado: "PENDIENTE",
				cantidad: 5,
				origenId: "alm-1",
				destinoId: "alm-2",
				productoId: "prod-1",
				tenantId: "tenant-test",
				deletedAt: null,
			} as any);
			mockCurrentTransfer({ estado: "PENDIENTE" });

			const result = await deleteTransferenciaAction("tr-1");

			expect(result.success).toBe(true);
			expect(mockTx.transferencia.updateMany).toHaveBeenCalledWith({
				where: {
					transferenciaId: "tr-1",
					tenantId: "tenant-test",
					deletedAt: null,
					estado: "PENDIENTE",
					cantidadRecibida: null,
					productoId: "prod-1", cantidad: 5, origenId: "alm-1", destinoId: "alm-2",
					puntoDeVentaOrigenId: null, puntoDeVentaDestinoId: null,
				},
				data: { estado: "CANCELADA", deletedAt: expect.any(Date) },
			});
		});

		it("oculta una transferencia legacy CANCELADA que aún no tiene deletedAt", async () => {
			vi.mocked(getCurrentUser).mockResolvedValue(mockUser);
			vi.mocked(prisma.transferencia.findFirst).mockResolvedValue({
				transferenciaId: "tr-1",
				estado: "CANCELADA",
				cantidad: 5,
				productoId: "prod-1",
				tenantId: "tenant-test",
				deletedAt: null,
			} as any);

			const result = await deleteTransferenciaAction("tr-1");

			expect(result.success).toBe(true);
			expect(mockTx.transferencia.updateMany).toHaveBeenCalledWith({
				where: {
					transferenciaId: "tr-1",
					tenantId: "tenant-test",
					deletedAt: null,
					estado: "CANCELADA",
				},
				data: { deletedAt: expect.any(Date) },
			});
		const { upsertStockUbicacion } = await import(
				"@/lib/services/stock-ubicacion-service"
			);
			expect(upsertStockUbicacion).not.toHaveBeenCalled();
		});

		it("tolera que otra solicitud haya reclamado primero la transferencia", async () => {
			vi.mocked(getCurrentUser).mockResolvedValue(mockUser);
			vi.mocked(prisma.transferencia.findFirst).mockResolvedValue({
				transferenciaId: "tr-1",
				estado: "COMPLETADA",
				cantidad: 5,
				origenId: "alm-1",
				destinoId: "alm-2",
				productoId: "prod-1",
				tenantId: "tenant-test",
				deletedAt: null,
			} as any);
			mockCurrentTransfer({ estado: "COMPLETADA" });
			mockTx.transferencia.updateMany.mockResolvedValueOnce({ count: 0 });
			mockTx.transferencia.findUnique.mockResolvedValueOnce({
				transferenciaId: "tr-1",
				tenantId: "tenant-test",
				deletedAt: new Date(),
				estado: "CANCELADA",
			} as any);

			const result = await deleteTransferenciaAction("tr-1");

			expect(result.success).toBe(true);
			expect(expectActionSuccess(result).data?.message).toBe("Transferencia ya cancelada");
			const { upsertStockUbicacion } = await import(
				"@/lib/services/stock-ubicacion-service"
			);
			expect(upsertStockUbicacion).not.toHaveBeenCalled();
		});

		it("rechaza la cancelación si otra solicitud completó la transferencia", async () => {
			vi.mocked(getCurrentUser).mockResolvedValue(mockUser);
			vi.mocked(prisma.transferencia.findFirst).mockResolvedValue({
				transferenciaId: "tr-1",
				estado: "PENDIENTE",
				cantidad: 5,
				origenId: "alm-1",
				destinoId: "alm-2",
				productoId: "prod-1",
				tenantId: "tenant-test",
				deletedAt: null,
			} as any);
			mockCurrentTransfer({ estado: "PENDIENTE" });
			mockTx.transferencia.updateMany.mockResolvedValueOnce({ count: 0 });
			mockTx.transferencia.findUnique.mockResolvedValueOnce({
				transferenciaId: "tr-1",
				tenantId: "tenant-test",
				deletedAt: null,
				estado: "COMPLETADA",
			} as any);

			const result = await deleteTransferenciaAction("tr-1");

			expect(result.success).toBe(false);
			expect(expectActionFailure(result).error?.code).toBe("CONFLICT");
		});

		it("no cancela si el destino ya consumió todo el stock transferido", async () => {
			vi.mocked(getCurrentUser).mockResolvedValue(mockUser);
			vi.mocked(prisma.transferencia.findFirst).mockResolvedValue({
				transferenciaId: "tr-1",
				estado: "COMPLETADA",
				cantidad: 5,
				origenId: "alm-1",
				destinoId: "alm-2",
				productoId: "prod-1",
				tenantId: "tenant-test",
				deletedAt: null,
			} as any);
			mockCurrentTransfer({ estado: "COMPLETADA" });
			const { upsertStockUbicacion } = await import(
				"@/lib/services/stock-ubicacion-service"
			);
			vi.mocked(upsertStockUbicacion).mockImplementation(
				async (_tx, opts: any) => {
					if (opts.delta < 0) {
						throw new ActionError(
							"Stock insuficiente en almacén alm-2",
							"STOCK_INSUFICIENTE",
						);
					}
				},
			);

			const result = await deleteTransferenciaAction("tr-1");

			expect(result.success).toBe(false);
			expect(expectActionFailure(result).error?.code).toBe("STOCK_INSUFICIENTE");
			expect(mockTx.transferencia.updateMany).toHaveBeenCalledTimes(1);
		});
		it("cancela transferencia exitosamente", async () => {
			vi.mocked(getCurrentUser).mockResolvedValue(mockUser);
			vi.mocked(prisma.transferencia.findFirst).mockResolvedValue({
				transferenciaId: "tr-1",
				estado: "COMPLETADA",
				cantidad: 5,
				origenId: "alm-1",
				destinoId: null,
				productoId: "prod-1",
				tenantId: "tenant-test",
				deletedAt: null,
				producto: { unidad: { simbolo: "u" }, nombre: "Test" } as any,
				origen: { nombre: "Almacén 1" } as any,
				destino: null,
				puntoDeVentaOrigen: null,
				puntoDeVentaDestino: null,
			} as any);
			mockCurrentTransfer({ estado: "COMPLETADA", destinoId: null });

			const result = await deleteTransferenciaAction("tr-1");
			expect(result.success).toBe(true);
			expect(mockTx.producto.update).not.toHaveBeenCalled();
		});

		it("cancela transferencia PENDIENTE sin revertir stock", async () => {
			vi.mocked(getCurrentUser).mockResolvedValue(mockUser);
			vi.mocked(prisma.transferencia.findFirst).mockResolvedValue({
				transferenciaId: "tr-1",
				estado: "PENDIENTE",
				cantidad: 5,
				origenId: "alm-1",
				destinoId: "alm-2",
				productoId: "prod-1",
				tenantId: "tenant-test",
				deletedAt: null,
				producto: { unidad: { simbolo: "u" }, nombre: "Test" } as any,
				origen: { nombre: "Almacén 1" } as any,
				destino: { nombre: "Almacén 2" } as any,
				puntoDeVentaOrigen: null,
				puntoDeVentaDestino: null,
			} as any);
			mockCurrentTransfer({ estado: "PENDIENTE" });

			const result = await deleteTransferenciaAction("tr-1");
			expect(result.success).toBe(true);

			const { upsertStockUbicacion } = await import(
				"@/lib/services/stock-ubicacion-service"
			);
			expect(upsertStockUbicacion).not.toHaveBeenCalled();
		});

		it("(FASE 3) revierte StockUbicacion al cancelar", async () => {
			/**
			 * Fase 3: deleteTransferenciaAction debe revertir el movimiento
			 * sobre StockUbicacion.
			 */
			vi.mocked(getCurrentUser).mockResolvedValue(mockUser);
			vi.mocked(prisma.transferencia.findFirst).mockResolvedValue({
				transferenciaId: "tr-1",
				estado: "COMPLETADA",
				cantidad: 5,
				origenId: "alm-1",
				destinoId: "alm-2",
				productoId: "prod-1",
				tenantId: "tenant-test",
				deletedAt: null,
				producto: { unidad: { simbolo: "u" }, nombre: "Test" } as any,
				origen: { nombre: "Almacén 1" } as any,
				destino: { nombre: "Almacén 2" } as any,
				puntoDeVentaOrigen: null,
				puntoDeVentaDestino: null,
			} as any);
			mockCurrentTransfer({ estado: "COMPLETADA" });

			const result = await deleteTransferenciaAction("tr-1");
			expect(result.success).toBe(true);

			// Fase 3: debe revertir StockUbicacion en origen y destino
			const { upsertStockUbicacion } = await import(
				"@/lib/services/stock-ubicacion-service"
			);
			// Revertir origen (alm-1): +5 (devolver lo que salió)
			expect(upsertStockUbicacion).toHaveBeenCalledWith(
				mockTx,
				expect.objectContaining({
					productoId: "prod-1",
					tipoUbicacion: "almacen",
					ubicacionId: "alm-1",
					delta: 5,
				}),
			);
			// Revertir destino (alm-2): -5 (devolver lo que llegó)
			expect(upsertStockUbicacion).toHaveBeenCalledWith(
				mockTx,
				expect.objectContaining({
					productoId: "prod-1",
					tipoUbicacion: "almacen",
					ubicacionId: "alm-2",
					delta: -5,
				}),
			);
		});
	});

	describe("auth requerido", () => {
		it("retorna AUTH_REQUIRED", async () => {
			vi.mocked(getCurrentUser).mockResolvedValue(null);
			const result = await getTransferenciasAction();
			expect(result.success).toBe(false);
			expect(expectActionFailure(result).error!.code).toBe("AUTH_REQUIRED");
		});
	});
});

describe("Kardex en ciclo de vida de transferencias", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mockTx.stockMoveLine.findMany.mockResolvedValue([]);
		mockTx.transferencia.updateMany.mockResolvedValue({ count: 1 });
	});
	const movOriginal = (overrides: Record<string, unknown> = {}) => ([
		{
			id: "m-out",
			productoId: "prod-1",
			tipoUbicacion: "almacen",
			ubicacionId: "alm-1",
			cantidad: -5,
			costoUnitario: 1200,
			secuencia: "SALIDA-0",
			createdAt: new Date("2026-01-01"),
			...overrides,
		},
		{
			id: "m-in",
			productoId: "prod-1",
			tipoUbicacion: "punto_venta",
			ubicacionId: "pv-1",
			cantidad: 5,
			costoUnitario: 1200,
			secuencia: "ENTRADA-0",
			createdAt: new Date("2026-01-01"),
			...overrides,
		},
	]);

	it("editar una transferencia completada revierte kardex y registra la nueva versión", async () => {
		vi.mocked(getCurrentUser).mockResolvedValue(mockUser);
		vi.mocked(prisma.transferencia.findFirst).mockResolvedValue({
			transferenciaId: "tr-1",
			productoId: "prod-1",
			cantidad: 5,
			costoUnitario: 1200,
			origenId: "alm-1",
			destinoId: null,
			puntoDeVentaOrigenId: null,
			puntoDeVentaDestinoId: "pv-1",
			estado: "COMPLETADA",
			tenantId: "tenant-test",
			deletedAt: null,
		} as any);
		mockTx.stockMoveLine.findMany.mockResolvedValue(movOriginal());

		const result = await updateTransferenciaAction({
			transferenciaId: "tr-1",
			productoId: "prod-1",
			cantidad: 7,
			tipoOrigen: "almacen",
			origenId: "alm-1",
			tipoDestino: "punto_venta",
			destinoId: "pv-1",
		});

		expect(result.success).toBe(true);
		const secuencias = mockTx.stockMoveLine.upsert.mock.calls.map(
			(c: any) => c[0].where.eventoKey.secuencia,
		);
		expect(secuencias).toEqual([
			"REV-SALIDA-0",
			"REV-ENTRADA-0",
			"SALIDA-1",
			"ENTRADA-1",
		]);
		const salidaNueva = mockTx.stockMoveLine.upsert.mock.calls.find(
			(c: any) => c[0].where.eventoKey.secuencia === "SALIDA-1",
		);
		expect(salidaNueva![0].create.cantidad).toBe(-7);
		// Mantiene el costo histórico del documento, no el precio actual
		expect(salidaNueva![0].create.costoUnitario).toBe(1200);
	});

	it("eliminar una transferencia completada compensa su kardex", async () => {
		vi.mocked(getCurrentUser).mockResolvedValue(mockUser);
		vi.mocked(prisma.transferencia.findFirst).mockResolvedValue({
			transferenciaId: "tr-1",
			productoId: "prod-1",
			cantidad: 5,
			origenId: "alm-1",
			destinoId: null,
			puntoDeVentaOrigenId: null,
			puntoDeVentaDestinoId: "pv-1",
			estado: "COMPLETADA",
			tenantId: "tenant-test",
			deletedAt: null,
		} as any);
		mockTx.transferencia.findUnique.mockResolvedValue({
			transferenciaId: "tr-1",
			tenantId: "tenant-test",
			deletedAt: null,
			estado: "COMPLETADA",
			productoId: "prod-1",
			cantidad: 5,
			origenId: "alm-1",
			destinoId: null,
			puntoDeVentaOrigenId: null,
			puntoDeVentaDestinoId: "pv-1",
		} as any);
		mockTx.transferencia.updateMany.mockResolvedValue({ count: 1 });
		mockTx.stockMoveLine.findMany.mockResolvedValue(movOriginal());

		const result = await deleteTransferenciaAction("tr-1");

		expect(result.success).toBe(true);
		const secuencias = mockTx.stockMoveLine.upsert.mock.calls.map(
			(c: any) => c[0].where.eventoKey.secuencia,
		);
		expect(secuencias).toEqual(["REV-SALIDA-0", "REV-ENTRADA-0"]);
	});

	it("eliminar una transferencia PENDIENTE no genera compensaciones", async () => {
		vi.mocked(getCurrentUser).mockResolvedValue(mockUser);
		vi.mocked(prisma.transferencia.findFirst).mockResolvedValue({
			transferenciaId: "tr-1",
			estado: "PENDIENTE",
			tenantId: "tenant-test",
			deletedAt: null,
		} as any);
		mockTx.transferencia.findUnique.mockResolvedValue({
			transferenciaId: "tr-1",
			tenantId: "tenant-test",
			deletedAt: null,
			estado: "PENDIENTE",
			productoId: "prod-1",
			cantidad: 5,
			origenId: "alm-1",
			destinoId: "alm-2",
		} as any);
		mockTx.transferencia.updateMany.mockResolvedValue({ count: 1 });

		const result = await deleteTransferenciaAction("tr-1");

		expect(result.success).toBe(true);
		expect(mockTx.stockMoveLine.upsert).not.toHaveBeenCalled();
		expect(mockTx.stockMoveLine.findMany).not.toHaveBeenCalled();
	});
});

describe("B-01: workflow, numeración por tenant y permisos", () => {
	// El beforeEach del describe padre no cubre este bloque (nivel raíz).
	beforeEach(() => {
		vi.clearAllMocks();
		vi.mocked(upsertStockUbicacion).mockReset();
		mockTx.transferencia.updateMany.mockResolvedValue({ count: 1 });
	});

	const dependiente: AuthenticatedUser = {
		userId: "user-dep",
		name: "Dependiente",
		email: "dep@test.com",
		role: "regularUser",
		isActive: true,
		tenantId: "tenant-test",
		tenantRole: "dependiente",
	};
	const manager: AuthenticatedUser = {
		...mockUser,
		role: "regularUser",
		tenantRole: "manager",
	};

	function mockCreateHappyPath() {
		vi.mocked(prisma.producto.findUnique).mockResolvedValue({
			id: "prod-1", nombre: "Test", stock: 100, precioCosto: 1000, tenantId: "tenant-test",
		} as any);
		vi.mocked(prisma.stockUbicacion.findUnique).mockResolvedValue({
			cantidadDisponible: 100,
		} as any);
		vi.mocked(prisma.almacen.findFirst).mockResolvedValue({ almacenId: "alm-1", nombre: "A1" } as any);
		vi.mocked(prisma.puntoDeVenta.findFirst).mockResolvedValue({ pvId: "pv-1", nombre: "PV" } as any);
		mockTx.transferencia.count.mockResolvedValue(3);
		mockTx.transferencia.create.mockResolvedValue({ transferenciaId: "tr-1" });
		mockTx.stockMoveLine.upsert.mockResolvedValue({ id: "m-1" });
	}

	it("la numeración se cuenta dentro del tenant, no global", async () => {
		vi.mocked(getCurrentUser).mockResolvedValue(mockUser);
		mockCreateHappyPath();

		const result = await createTransferenciaAction({
			productos: [{ productoId: "prod-1", cantidad: 5 }],
			tipoOrigen: "almacen",
			origenId: "alm-1",
			tipoDestino: "punto_venta",
			destinoId: "pv-1",
		});

		expect(result.success).toBe(true);
		expect(mockTx.transferencia.count).toHaveBeenCalledWith(
			expect.objectContaining({
				where: expect.objectContaining({ tenantId: "tenant-test" }),
			}),
		);
	});

	it("un dependiente no puede aprobar transferencias", async () => {
		vi.mocked(getCurrentUser).mockResolvedValue(dependiente);

		const result = await aprobarTransferenciaAction({ transferenciaId: "tr-1" });

		expect(result.success).toBe(false);
		expect(expectActionFailure(result).error?.code).toBe("FORBIDDEN");
		// El gate corre antes de cualquier consulta de datos.
		expect(prisma.transferencia.findFirst).not.toHaveBeenCalled();
	});

	it("un manager sí puede aprobar (PENDIENTE → APROBADA)", async () => {
		vi.mocked(getCurrentUser).mockResolvedValue(manager);
		vi.mocked(prisma.transferencia.findFirst).mockResolvedValue({
			transferenciaId: "tr-1",
			tenantId: "tenant-test",
			estado: "PENDIENTE",
			deletedAt: null,
		} as any);
		mockTx.transferencia.update.mockResolvedValue({});

		const result = await aprobarTransferenciaAction({ transferenciaId: "tr-1" });

		expect(result.success).toBe(true);
	});

	it("un dependiente no puede rechazar transferencias", async () => {
		vi.mocked(getCurrentUser).mockResolvedValue(dependiente);

		const result = await rechazarTransferenciaAction({
			transferenciaId: "tr-1",
			motivo: "Sin disponibilidad",
		});

		expect(result.success).toBe(false);
		expect(expectActionFailure(result).error?.code).toBe("FORBIDDEN");
	});

	it("recepción parcial mueve solo lo recibido y lo registra en el documento", async () => {
		vi.mocked(getCurrentUser).mockResolvedValue(mockUser);
		vi.mocked(prisma.transferencia.findFirst).mockResolvedValue({
			transferenciaId: "tr-1",
			tenantId: "tenant-test",
			estado: "APROBADA",
			deletedAt: null,
			productoId: "prod-1",
			cantidad: 10,
			origenId: "alm-1",
			destinoId: "alm-2",
			puntoDeVentaOrigenId: null,
			puntoDeVentaDestinoId: null,
			costoUnitario: 100,
			producto: { precioCosto: 100 },
		} as any);
		mockTx.transferencia.updateMany.mockResolvedValue({ count: 1 });

		const result = await completarTransferenciaAction({
			transferenciaId: "tr-1",
			cantidadRecibida: 4,
			claveRecepcion: "8e8d34ee-968a-4b8e-8938-9306ceb4dc78",
		});

		expect(result.success).toBe(true);
		// Stock: solo 4 unidades, no las 10 enviadas.
		expect(upsertStockUbicacion).toHaveBeenCalledWith(
			mockTx,
			expect.objectContaining({ ubicacionId: "alm-1", delta: -4 }),
		);
		expect(upsertStockUbicacion).toHaveBeenCalledWith(
			mockTx,
			expect.objectContaining({ ubicacionId: "alm-2", delta: 4 }),
		);
		// El documento conserva la evidencia de la recepción parcial.
		expect(mockTx.transferencia.updateMany).toHaveBeenCalledWith(
			expect.objectContaining({
				data: expect.objectContaining({
					estado: "PARCIAL",
					cantidadRecibida: 4,
				}),
			}),
		);
	});

	it("recepción total (sin cantidadRecibida) mueve todo como antes", async () => {
		vi.mocked(getCurrentUser).mockResolvedValue(mockUser);
		vi.mocked(prisma.transferencia.findFirst).mockResolvedValue({
			transferenciaId: "tr-1",
			tenantId: "tenant-test",
			estado: "APROBADA",
			deletedAt: null,
			productoId: "prod-1",
			cantidad: 10,
			origenId: "alm-1",
			destinoId: "alm-2",
			puntoDeVentaOrigenId: null,
			puntoDeVentaDestinoId: null,
			costoUnitario: 100,
			producto: { precioCosto: 100 },
		} as any);
		mockTx.transferencia.updateMany.mockResolvedValue({ count: 1 });

		const result = await completarTransferenciaAction({ transferenciaId: "tr-1" });

		expect(result.success).toBe(true);
		expect(upsertStockUbicacion).toHaveBeenCalledWith(
			mockTx,
			expect.objectContaining({ ubicacionId: "alm-1", delta: -10 }),
		);
	});

	it("rechaza cantidadRecibida mayor que la enviada", async () => {
		vi.mocked(getCurrentUser).mockResolvedValue(mockUser);
		vi.mocked(prisma.transferencia.findFirst).mockResolvedValue({
			transferenciaId: "tr-1",
			tenantId: "tenant-test",
			estado: "APROBADA",
			deletedAt: null,
			productoId: "prod-1",
			cantidad: 10,
		} as any);

		const result = await completarTransferenciaAction({
			transferenciaId: "tr-1",
			cantidadRecibida: 99,
			claveRecepcion: "8e8d34ee-968a-4b8e-8938-9306ceb4dc78",
		});

		expect(result.success).toBe(false);
		expect(expectActionFailure(result).error?.code).toBe("VALIDATION_ERROR");
	});
});

describe("B-1: despacho EN_TRANSITO (Sesión B)", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		vi.mocked(upsertStockUbicacion).mockReset();
		mockTx.transferencia.updateMany.mockResolvedValue({ count: 1 });
	});

	const operador: AuthenticatedUser = {
		...mockUser,
		role: "regularUser",
		tenantRole: "manager",
	};
	const sinPermisoGestion: AuthenticatedUser = {
		...mockUser,
		role: "regularUser",
		permissions: new Set<string>(),
	};

	function mockTransferenciaAprobada() {
		vi.mocked(prisma.transferencia.findFirst).mockResolvedValue({
			transferenciaId: "tr-1",
			tenantId: "tenant-test",
			deletedAt: null,
			estado: "APROBADA",
			productoId: "prod-1",
			cantidad: 10,
			origenId: "alm-1",
			destinoId: "alm-2",
			puntoDeVentaOrigenId: null,
			puntoDeVentaDestinoId: null,
		} as any);
	}

	it("despacha una transferencia aprobada a EN_TRANSITO sin mover stock", async () => {
		vi.mocked(getCurrentUser).mockResolvedValue(operador);
		mockTransferenciaAprobada();

		const result = await despacharTransferenciaAction({ transferenciaId: "tr-1" });

		expect(result.success).toBe(true);
		expect(mockTx.transferencia.updateMany).toHaveBeenCalledWith({
			where: {
				transferenciaId: "tr-1",
				tenantId: "tenant-test",
				deletedAt: null,
				estado: "APROBADA",
			},
			data: { estado: "EN_TRANSITO" },
		});
		expect(upsertStockUbicacion).not.toHaveBeenCalled();
		expect(mockTx.stockMoveLine.upsert).not.toHaveBeenCalled();
	});

	it("un usuario sin permiso de gestión no puede despachar", async () => {
		vi.mocked(getCurrentUser).mockResolvedValue(sinPermisoGestion);

		const result = await despacharTransferenciaAction({ transferenciaId: "tr-1" });

		expect(result.success).toBe(false);
  if (result.success) throw new Error("Expected action failure");
		expect(result.error?.code).toBe("FORBIDDEN");
		// El gate corre antes de cualquier consulta de datos.
		expect(prisma.transferencia.findFirst).not.toHaveBeenCalled();
	});

	it("rechaza despachar una transferencia no aprobada", async () => {
		vi.mocked(getCurrentUser).mockResolvedValue(operador);
		mockTransferenciaAprobada();
		vi.mocked(prisma.transferencia.findFirst).mockResolvedValue({
			transferenciaId: "tr-1",
			tenantId: "tenant-test",
			deletedAt: null,
			estado: "PENDIENTE",
		} as any);

		const result = await despacharTransferenciaAction({ transferenciaId: "tr-1" });

		expect(result.success).toBe(false);
  if (result.success) throw new Error("Expected action failure");
		expect(result.error?.code).toBe("VALIDATION_ERROR");
		expect(mockTx.transferencia.updateMany).not.toHaveBeenCalled();
	});

	it("falla con CONFLICT si el claim pierde la carrera", async () => {
		vi.mocked(getCurrentUser).mockResolvedValue(operador);
		mockTransferenciaAprobada();
		mockTx.transferencia.updateMany.mockResolvedValueOnce({ count: 0 });
		mockTx.transferencia.findUnique.mockResolvedValueOnce({
			transferenciaId: "tr-1",
			tenantId: "tenant-test",
			deletedAt: null,
			estado: "EN_TRANSITO",
		} as any);

		const result = await despacharTransferenciaAction({ transferenciaId: "tr-1" });

		expect(result.success).toBe(false);
  if (result.success) throw new Error("Expected action failure");
		expect(result.error?.code).toBe("CONFLICT");
	});
});

describe("B-2: recepción parcial real (Sesión B)", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		vi.mocked(upsertStockUbicacion).mockReset();
		mockTx.transferencia.updateMany.mockResolvedValue({ count: 1 });
	});

	const operador: AuthenticatedUser = {
		...mockUser,
		role: "regularUser",
		tenantRole: "manager",
	};
	const sinPermisoGestion: AuthenticatedUser = {
		...mockUser,
		role: "regularUser",
		permissions: new Set<string>(),
	};

	function mockTransferencia(overrides: Record<string, unknown> = {}) {
		vi.mocked(prisma.transferencia.findFirst).mockResolvedValue({
			transferenciaId: "tr-1",
			tenantId: "tenant-test",
			deletedAt: null,
			estado: "APROBADA",
			productoId: "prod-1",
			cantidad: 10,
			cantidadRecibida: null,
			costoUnitario: 100,
			origenId: "alm-1",
			destinoId: "alm-2",
			puntoDeVentaOrigenId: null,
			puntoDeVentaDestinoId: null,
			producto: { id: "prod-1", precioCosto: 100 },
			...overrides,
		} as any);
	}


	it.each([
		{ cantidad: 6, recibidaAnterior: 10 },
		{ cantidad: 14, recibidaAnterior: 10 },
		{ cantidad: 6, recibidaAnterior: null },
		{ cantidad: 14, recibidaAnterior: null },
	])("editar COMPLETADA a $cantidad conserva coherencia con recibido $recibidaAnterior", async ({ cantidad, recibidaAnterior }) => {
		vi.mocked(getCurrentUser).mockResolvedValue(operador);
		mockTransferencia({ estado: "COMPLETADA", cantidadRecibida: recibidaAnterior });

		const result = await updateTransferenciaAction({
			transferenciaId: "tr-1",
			productoId: "prod-1",
			cantidad,
			tipoOrigen: "almacen",
			origenId: "alm-1",
			tipoDestino: "almacen",
			destinoId: "alm-2",
		});

		expect(result.success).toBe(true);
		const persisted = {
			estado: "COMPLETADA",
			cantidad: 10,
			cantidadRecibida: recibidaAnterior,
			...mockTx.transferencia.updateMany.mock.calls[0][0].data,
		};
		expect(persisted.cantidadRecibida).toBe(recibidaAnterior === null ? null : cantidad);
		expect(calcularAporteRecibido([persisted])).toBe(cantidad);
		expect(upsertStockUbicacion).toHaveBeenCalledWith(
			mockTx, expect.objectContaining({ ubicacionId: "alm-2", delta: cantidad }),
		);
	});

	it.each([4, null])("cancelar detecta recepción concurrente desde %s sin revertir stock", async (cantidadRecibida) => {
		vi.mocked(getCurrentUser).mockResolvedValue(operador);
		mockTransferencia({ estado: "PARCIAL", cantidadRecibida });
		const snapshot = {
			tenantId: "tenant-test", deletedAt: null, estado: "PARCIAL",
			productoId: "prod-1", cantidad: 10, cantidadRecibida,
			origenId: "alm-1", destinoId: "alm-2",
		};
		mockTx.transferencia.findUnique
			.mockResolvedValueOnce(snapshot)
			.mockResolvedValueOnce({ ...snapshot, cantidadRecibida: 6 });
		// Una recepción se confirma entre lectura y reclamo sin cambiar PARCIAL.
		mockTx.transferencia.updateMany.mockImplementationOnce(async ({ where }) => ({
			count: where.cantidadRecibida === 6 || !("cantidadRecibida" in where) ? 1 : 0,
		}));

		const result = await deleteTransferenciaAction("tr-1");

		expect(result.success).toBe(false);
  if (result.success) throw new Error("Expected action failure");
		expect(result.error?.code).toBe("CONFLICT");
		expect(mockTx.transferencia.updateMany).toHaveBeenCalledWith(expect.objectContaining({
			where: expect.objectContaining({ cantidadRecibida }),
		}));
		expect(upsertStockUbicacion).not.toHaveBeenCalled();
		expect(mockTx.stockMoveLine.findMany).not.toHaveBeenCalled();
		expect(mockTx.stockMoveLine.upsert).not.toHaveBeenCalled();
		expect(mockTx.producto.update).not.toHaveBeenCalled();
	});

	it("completar exige el permiso de gestión", async () => {
		vi.mocked(getCurrentUser).mockResolvedValue(sinPermisoGestion);

		const result = await completarTransferenciaAction({ transferenciaId: "tr-1" });

		expect(result.success).toBe(false);
  if (result.success) throw new Error("Expected action failure");
		expect(result.error?.code).toBe("FORBIDDEN");
		expect(prisma.transferencia.findFirst).not.toHaveBeenCalled();
	});

	it("primera recepción parcial persiste PARCIAL, mueve solo lo recibido y deja evidencia", async () => {
		vi.mocked(getCurrentUser).mockResolvedValue(operador);
		mockTransferencia({ estado: "APROBADA", cantidadRecibida: null });

		const result = await completarTransferenciaAction({
			transferenciaId: "tr-1",
			cantidadRecibida: 4,
			claveRecepcion: "8e8d34ee-968a-4b8e-8938-9306ceb4dc78",
		});

		expect(result.success).toBe(true);
		expect(mockTx.transferencia.updateMany).toHaveBeenCalledWith(
			expect.objectContaining({
				where: expect.objectContaining({
					estado: { in: ["APROBADA", "EN_TRANSITO", "PARCIAL"] },
					cantidadRecibida: null,
				}),
				data: expect.objectContaining({
					estado: "PARCIAL",
					cantidadRecibida: 4,
				}),
			}),
		);
		expect(upsertStockUbicacion).toHaveBeenCalledWith(
			mockTx,
			expect.objectContaining({ ubicacionId: "alm-1", delta: -4 }),
		);
		expect(upsertStockUbicacion).toHaveBeenCalledWith(
			mockTx,
			expect.objectContaining({ ubicacionId: "alm-2", delta: 4 }),
		);
	});

	it("la primera recepción registra SALIDA-0/ENTRADA-0 en el kardex", async () => {
		vi.mocked(getCurrentUser).mockResolvedValue(operador);
		mockTransferencia({ estado: "EN_TRANSITO", cantidadRecibida: null });

		const result = await completarTransferenciaAction({
			transferenciaId: "tr-1",
			cantidadRecibida: 4,
			claveRecepcion: "8e8d34ee-968a-4b8e-8938-9306ceb4dc78",
		});

		expect(result.success).toBe(true);
		const secuencias = mockTx.stockMoveLine.upsert.mock.calls.map(
			(c: any[]) => c[0].create.secuencia,
		);
		expect(secuencias).toEqual(["SALIDA-0", "ENTRADA-0"]);
		expect(mockTx.stockMoveLine.upsert).toHaveBeenCalledWith(
			expect.objectContaining({
				create: expect.objectContaining({ cantidad: -4, ubicacionId: "alm-1" }),
			}),
		);
	});

	it("una recepción adicional acumula hasta COMPLETADA y mueve solo el delta", async () => {
		vi.mocked(getCurrentUser).mockResolvedValue(operador);
		mockTransferencia({ estado: "PARCIAL", cantidadRecibida: 4 });
		mockTx.stockMoveLine.findMany.mockResolvedValueOnce([
			{ secuencia: "SALIDA-0", cantidad: -4 },
			{ secuencia: "ENTRADA-0", cantidad: 4 },
		] as any);

		const result = await completarTransferenciaAction({
			transferenciaId: "tr-1",
			cantidadRecibida: 6,
			claveRecepcion: "8e8d34ee-968a-4b8e-8938-9306ceb4dc78",
		});

		expect(result.success).toBe(true);
		expect(mockTx.transferencia.updateMany).toHaveBeenCalledWith(
			expect.objectContaining({
				where: expect.objectContaining({ cantidadRecibida: 4 }),
				data: expect.objectContaining({
					estado: "COMPLETADA",
					cantidadRecibida: 10,
				}),
			}),
		);
		expect(upsertStockUbicacion).toHaveBeenCalledWith(
			mockTx,
			expect.objectContaining({ ubicacionId: "alm-1", delta: -6 }),
		);
		expect(upsertStockUbicacion).toHaveBeenCalledWith(
			mockTx,
			expect.objectContaining({ ubicacionId: "alm-2", delta: 6 }),
		);
		const secuencias = mockTx.stockMoveLine.upsert.mock.calls.map(
			(c: any[]) => c[0].create.secuencia,
		);
		expect(secuencias).toEqual(["SALIDA-1", "ENTRADA-1"]);
	});

	it("rechaza una recepción que supera el pendiente", async () => {
		vi.mocked(getCurrentUser).mockResolvedValue(operador);
		mockTransferencia({ estado: "PARCIAL", cantidadRecibida: 4 });

		const result = await completarTransferenciaAction({
			transferenciaId: "tr-1",
			cantidadRecibida: 7,
			claveRecepcion: "8e8d34ee-968a-4b8e-8938-9306ceb4dc78",
		});

		expect(result.success).toBe(false);
  if (result.success) throw new Error("Expected action failure");
		expect(result.error?.code).toBe("VALIDATION_ERROR");
		expect(mockTx.transferencia.updateMany).not.toHaveBeenCalled();
		expect(upsertStockUbicacion).not.toHaveBeenCalled();
	});

	it("cancelar una PARCIAL revierte las unidades ya recibidas", async () => {
		vi.mocked(getCurrentUser).mockResolvedValue(operador);
		vi.mocked(prisma.transferencia.findFirst).mockResolvedValue({
			transferenciaId: "tr-1",
			tenantId: "tenant-test",
			deletedAt: null,
			estado: "PARCIAL",
			productoId: "prod-1",
			cantidad: 10,
			cantidadRecibida: 4,
			origenId: "alm-1",
			destinoId: "alm-2",
			puntoDeVentaOrigenId: null,
			puntoDeVentaDestinoId: null,
		} as any);
		mockTx.transferencia.findUnique.mockResolvedValueOnce({
			transferenciaId: "tr-1",
			tenantId: "tenant-test",
			deletedAt: null,
			estado: "PARCIAL",
			productoId: "prod-1",
			cantidad: 10,
			cantidadRecibida: 4,
			origenId: "alm-1",
			destinoId: "alm-2",
			puntoDeVentaOrigenId: null,
			puntoDeVentaDestinoId: null,
		} as any);

		const result = await deleteTransferenciaAction("tr-1");

		expect(result.success).toBe(true);
		// El origen recupera lo recibido; el destino lo descuenta.
		expect(upsertStockUbicacion).toHaveBeenCalledWith(
			mockTx,
			expect.objectContaining({ ubicacionId: "alm-1", delta: 4 }),
		);
		expect(upsertStockUbicacion).toHaveBeenCalledWith(
			mockTx,
			expect.objectContaining({ ubicacionId: "alm-2", delta: -4 }),
		);
	});

	it("no permite editar una transferencia en tránsito", async () => {
		vi.mocked(getCurrentUser).mockResolvedValue(operador);
		vi.mocked(prisma.transferencia.findFirst).mockResolvedValue({
			transferenciaId: "tr-1",
			tenantId: "tenant-test",
			deletedAt: null,
			estado: "EN_TRANSITO",
			productoId: "prod-1",
			cantidad: 10,
			origenId: "alm-1",
			destinoId: "alm-2",
			puntoDeVentaOrigenId: null,
			puntoDeVentaDestinoId: null,
		} as any);

		const result = await updateTransferenciaAction({
			transferenciaId: "tr-1",
			productoId: "prod-1",
			cantidad: 5,
			tipoOrigen: "almacen",
			origenId: "alm-1",
			tipoDestino: "almacen",
			destinoId: "alm-2",
		});

		expect(result.success).toBe(false);
  if (result.success) throw new Error("Expected action failure");
		expect(result.error?.code).toBe("VALIDATION_ERROR");
		expect(mockTx.transferencia.update).not.toHaveBeenCalled();
	});

	it("no permite editar una transferencia con recepción parcial", async () => {
		vi.mocked(getCurrentUser).mockResolvedValue(operador);
		vi.mocked(prisma.transferencia.findFirst).mockResolvedValue({
			transferenciaId: "tr-1",
			tenantId: "tenant-test",
			deletedAt: null,
			estado: "PARCIAL",
			productoId: "prod-1",
			cantidad: 10,
			cantidadRecibida: 4,
			origenId: "alm-1",
			destinoId: "alm-2",
			puntoDeVentaOrigenId: null,
			puntoDeVentaDestinoId: null,
		} as any);

		const result = await updateTransferenciaAction({
			transferenciaId: "tr-1",
			productoId: "prod-1",
			cantidad: 5,
			tipoOrigen: "almacen",
			origenId: "alm-1",
			tipoDestino: "almacen",
			destinoId: "alm-2",
		});

		expect(result.success).toBe(false);
  if (result.success) throw new Error("Expected action failure");
		expect(result.error?.code).toBe("VALIDATION_ERROR");
		expect(mockTx.transferencia.update).not.toHaveBeenCalled();
	});

	it("el listado expone cantidadRecibida para la UI", async () => {
		vi.mocked(getCurrentUser).mockResolvedValue(operador);
		vi.mocked(prisma.transferencia.findMany).mockResolvedValue([
			{
				transferenciaId: "tr-1",
				producto: { nombre: "P", codigoInterno: "C1" },
				cantidad: 10,
				cantidadRecibida: 4,
				estado: "PARCIAL",
				origen: { almacenId: "alm-1", nombre: "A1" },
				destino: { almacenId: "alm-2", nombre: "A2" },
				puntoDeVentaOrigen: null,
				puntoDeVentaDestino: null,
				creadoPor: null,
				createdAt: new Date("2026-09-26"),
				updatedAt: new Date("2026-09-26"),
			},
		] as any);
		vi.mocked(prisma.transferencia.count).mockResolvedValue(1);

		const result = await getTransferenciasAction({ page: 1, limit: 10 });

		expect(result.success).toBe(true);
  if (!result.success) throw new Error("Expected action success");
		expect(result.data!.transferencias[0].cantidadRecibida).toBe(4);
	});
});

describe("Ronda 2: una edición pierde si el traslado cambió", () => {
	it.each([
		{ estado: "COMPLETADA", cantidad: 6, deletedAt: null },
		{ estado: "CANCELADA", cantidad: 5, deletedAt: new Date() },
	])("no aplica stock desde una lectura vieja cuando queda $estado", async (actual) => {
		vi.clearAllMocks();
		vi.mocked(getCurrentUser).mockResolvedValue(mockUser);
		const snapshot = {
			transferenciaId: "tr-1", tenantId: "tenant-test", estado: "COMPLETADA",
			deletedAt: null, cantidad: 5, cantidadRecibida: null, costoUnitario: 100,
			productoId: "prod-1", origenId: "alm-1", destinoId: "alm-2",
			puntoDeVentaOrigenId: null, puntoDeVentaDestinoId: null,
		};
		vi.mocked(prisma.transferencia.findFirst).mockResolvedValueOnce(snapshot as never);
		mockTx.transferencia.updateMany.mockImplementationOnce(async ({ where }) => {
			const vigente = { ...snapshot, ...actual } as Record<string, unknown>;
			return { count: Object.entries(where).every(([key, val]) => vigente[key] === val) ? 1 : 0 };
		});
		const result = await updateTransferenciaAction({
			transferenciaId: "tr-1", productoId: "prod-1", cantidad: 7,
			tipoOrigen: "almacen", origenId: "alm-1",
			tipoDestino: "almacen", destinoId: "alm-2",
		});

		expect(expectActionFailure(result).error.code).toBe("CONFLICT");
		expect(upsertStockUbicacion).not.toHaveBeenCalled();
		expect(mockTx.stockMoveLine.upsert).not.toHaveBeenCalled();
	});
});


describe("Ronda 2: reintentos de recepción", () => {
	it("después de perder la respuesta no vuelve a ingresar 4 unidades", async () => {
		vi.clearAllMocks();
		vi.mocked(getCurrentUser).mockResolvedValue(mockUser);
		const snapshot = {
			transferenciaId: "tr-1", tenantId: "tenant-test", estado: "EN_TRANSITO",
			deletedAt: null, cantidad: 10, cantidadRecibida: null, costoUnitario: 100,
			productoId: "prod-1", origenId: "alm-1", destinoId: "alm-2",
			puntoDeVentaOrigenId: null, puntoDeVentaDestinoId: null,
			producto: { precioCosto: 100 },
		};
		mockTx.transferencia.updateMany.mockReset();
		vi.mocked(prisma.transferencia.findFirst).mockReset();
		let vigente = snapshot;
		vi.mocked(prisma.transferencia.findFirst).mockResolvedValue(vigente as never);
		mockTx.transferencia.updateMany.mockImplementation(async ({ data }) => {
			vigente = { ...vigente, ...data };
			return { count: 1 };
		});
		const input = { transferenciaId: "tr-1", cantidadRecibida: 4,
			claveRecepcion: "8e8d34ee-968a-4b8e-8938-9306ceb4dc78" };
		const primera = await completarTransferenciaAction(input);
		vi.mocked(prisma.transferencia.findFirst).mockResolvedValue(vigente as never);
		const reintento = await completarTransferenciaAction(input);
		const conflicto = await completarTransferenciaAction({ ...input, cantidadRecibida: 2 });
		expect(expectActionSuccess(reintento).data).toEqual(expectActionSuccess(primera).data);
		expect(vigente.cantidadRecibida).toBe(4);
		expect(mockTx.stockMoveLine.upsert).toHaveBeenCalledTimes(2);
		expect(upsertStockUbicacion).toHaveBeenCalledTimes(2);
		expect(expectActionFailure(conflicto).error.code).toBe("CONFLICT");
	});
});
