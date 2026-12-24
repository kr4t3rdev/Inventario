/**
 * @description Tests unitarios para Server Actions de productos.
 * Sigue TDD: RED → GREEN → REFACTOR.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { expectActionFailure, expectActionSuccess } from "@/test/action-response";

// Mockeamos dependencias ANTES de importar el módulo
vi.mock("@/lib/server-actions/get-current-user");
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/generated/prisma/client", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@/generated/prisma/client")>();
	class MockPrismaClientKnownRequestError extends Error {
		code: string;
		constructor(
			message: string,
			opts: { code: string; clientVersion: string },
		) {
			super(message);
			this.code = opts.code;
			this.name = "PrismaClientKnownRequestError";
		}
	}
	const EstadoPeriodo = {
		BORRADOR: "BORRADOR",
		ABIERTO: "ABIERTO",
		EN_CIERRE: "EN_CIERRE",
		CERRADO: "CERRADO",
		APROBADO: "APROBADO",
		REABIERTO: "REABIERTO",
	} as const;
return {
			EstadoPeriodo,
			Prisma: {
				Decimal: actual.Prisma.Decimal,
				PrismaClientKnownRequestError: MockPrismaClientKnownRequestError,
				PrismaClientValidationError: class extends Error {
					constructor(message: string, clientVersion: string) {
						super(message);
						this.name = "PrismaClientValidationError";
					}
				},
			},
		};
	});
vi.mock("@/lib/prisma", () => {
	const tx = {
		producto: {
			findMany: vi.fn(),
			findUnique: vi.fn(),
			count: vi.fn(),
			create: vi.fn(),
			update: vi.fn(),
			delete: vi.fn(),
		},
		precioProducto: {
			upsert: vi.fn(),
		},
		gastoCompra: {
			findMany: vi.fn(),
			count: vi.fn(),
			create: vi.fn(),
		},
		stockUbicacion: {
			findMany: vi.fn(),
		},
		categoria: {
			findUnique: vi.fn(),
			findFirst: vi.fn(),
		},
		vendor: { findUnique: vi.fn() },
		listaPrecio: {
			count: vi.fn(),
		},
		productoPlantilla: { findFirst: vi.fn() },
	};
	return {
		prisma: {
			producto: tx.producto,
			precioProducto: tx.precioProducto,
			gastoCompra: tx.gastoCompra,
			stockUbicacion: tx.stockUbicacion,
			categoria: tx.categoria,
			vendor: tx.vendor,
			listaPrecio: tx.listaPrecio,
			productoPlantilla: tx.productoPlantilla,
			miEmpresa: {
				findUnique: vi.fn().mockResolvedValue({ usaCodigoEan13: false }),
			},
			tenantLicense: {
				findFirst: vi.fn().mockResolvedValue({ maxProductos: 999 }),
			},
			$transaction: vi
				.fn()
				// El callback recibe el mismo cliente simulado; un nombre distinto
				// para el parametro evita la auto-referencia `typeof tx` dentro de
				// su propia anotacion (TS2502).
				.mockImplementation(async (callback: (client: typeof tx) => unknown) =>
					callback(tx),
				),
		},
	};
});
vi.mock("@/lib/services/stock-ubicacion-service", () => ({
	upsertStockUbicacion: vi.fn(),
}));
vi.mock("@/lib/product-business-code", () => ({
	resolveTaxonomySegments: vi.fn(() => ({ idSeccionCodigo: "01", especificoCodigo: "001" })),
	normalizeProveedorCodigo: vi.fn(() => "12"),
}));
vi.mock("@/lib/product-business-code.server", () => ({
	generateProductCodeWithRetry: vi.fn().mockResolvedValue({
		codigoNegocio: "1201001000100", proveedorCodigo: "12", idSeccionCodigo: "01",
		especificoCodigo: "001", surtidoCodigo: "0001", dcCodigo: "0",
	}),
}));
vi.mock("@/lib/ean13-utils", () => ({
	FindNextAvailableSurtido: vi.fn().mockResolvedValue("0001"),
	ValidateAssembledCode: vi.fn(() => true),
}));
vi.mock("@/features/contabilidad/services/accounting-tenant-lock-service", () => ({
	acquireAccountingTenantLock: vi.fn().mockResolvedValue(undefined),
}));
// auth-middleware importa platform-prisma (cliente sin escope) y ejecuta
// buildPlatformClient al cargar; lo mockeamos para que no instancie el cliente base.
vi.mock("@/lib/db/platform-prisma", () => ({
	prismaPlatform: {} as unknown,
	default: {} as unknown,
}));
vi.mock("@/lib/cost-history-utils", () => ({
	recordCostChange: vi.fn(),
	CostChangeReason: {
		RESTOCK: "RESTOCK",
	},
}));
vi.mock("@/lib/restock-utils", () => {
	const actual = vi.importActual("@/lib/restock-utils");
	return {
		...actual,
		executeProductInstanceCreationWorkflow: vi.fn(),
	};
});
const formalPostingMocks = vi.hoisted(() => ({ emitSettlement: vi.fn() }));
vi.mock("@/features/contabilidad-formal/services/settlement-posting-service", () => ({
	emitirEventoLiquidacion: formalPostingMocks.emitSettlement,
}));

import { getCurrentUser } from "@/lib/server-actions/get-current-user";
import { prisma } from "@/lib/prisma";
import { upsertStockUbicacion } from "@/lib/services/stock-ubicacion-service";
import { acquireAccountingTenantLock } from "@/features/contabilidad/services/accounting-tenant-lock-service";
import { executeProductInstanceCreationWorkflow } from "@/lib/restock-utils";
import {
	getProductosAction,
	createProductoAction,
	updateProductoAction,
	deleteProductoAction,
	restockProductoAction,
} from "@/features/productos/actions";
import type { AuthenticatedUser } from "@/lib/auth-middleware";

// ─── Helpers ───────────────────────────────────────────────

const mockUser: AuthenticatedUser = {
	userId: "user-test-1",
	name: "Test",
	email: "test@test.com",
	role: "admin",
	isActive: true,
	tenantId: "tenant-test",
	tenantRole: "manager",
};

// Fila minima a proposito: los tests solo asertan sobre estos campos. Se acota
// aqui una sola vez (convencion del archivo) en vez de en cada mock.
const mockProducto = {
	id: "prod-1",
	nombre: "Producto Test",
	descripcion: "Descripción",
	precioCosto: 100,
	precioVenta: 200,
	stock: 50,
	stockMinimo: 10,
	codigoInterno: "12345678901",
	proveedorCodigo: null,
	categoriaId: "cat-1",
	subcategoriaId: null,
	unidadId: "unidad-1",
	vendorId: null,
	almacenId: "almacen-1",
	puntoDeVentaId: null,
	fotos: [],
	tenantId: "tenant-test",
	esCompuesto: false,
	createdAt: new Date("2025-01-01"),
	updatedAt: new Date("2025-01-01"),
} as any;

// ─── Tests ─────────────────────────────────────────────────

describe("Productos Server Actions", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		vi.mocked(prisma.miEmpresa.findUnique).mockResolvedValue({ usaCodigoEan13: false } as never);
		vi.stubEnv("PERIODO_GUARD_ENABLED", "false");
	});

	// ─── getProductosAction ───────────────────────

	describe("getProductosAction", () => {
		it("retorna lista de productos del tenant", async () => {
			vi.mocked(getCurrentUser).mockResolvedValue(mockUser);
			vi.mocked(prisma.producto.findMany).mockResolvedValue([mockProducto]);
			vi.mocked(prisma.stockUbicacion.findMany).mockResolvedValue([
				{ productoId: "prod-1", cantidad: 30 },
				{ productoId: "prod-1", cantidad: 20 },
			] as any);

			const result = await getProductosAction();

			expect(result.success).toBe(true);
			expect(expectActionSuccess(result).data).toHaveLength(1);
			expect(expectActionSuccess(result).data![0].nombre).toBe("Producto Test");
			expect(prisma.producto.findMany).toHaveBeenCalledWith(
				expect.objectContaining({
					where: expect.objectContaining({ tenantId: "tenant-test" }),
				}),
			);
		});

		it("retorna lista vacía si no hay productos", async () => {
			vi.mocked(getCurrentUser).mockResolvedValue(mockUser);
			vi.mocked(prisma.producto.findMany).mockResolvedValue([]);
			vi.mocked(prisma.stockUbicacion.findMany).mockResolvedValue([] as any);

			const result = await getProductosAction();

			expect(result.success).toBe(true);
			expect(expectActionSuccess(result).data).toEqual([]);
		});
	});

	// ─── createProductoAction ─────────────────────

	describe("createProductoAction", () => {
		const validInput = {
			nombre: "Nuevo Producto",
			descripcion: "Descripción",
			precioCosto: 500,
			precioVenta: 1000,
			stock: 0,
			stockMinimo: 5,
			codigoInterno: null as string | null,
			proveedorCodigo: null as string | null,
			categoriaId: "cat-1",
			subcategoriaId: null as string | null,
			unidadId: "unidad-1",
			vendorId: null as string | null,
			almacenId: "almacen-1",
			puntoDeVentaId: null as string | null,
			fotos: [],
		};

		it("espera el bloqueo contable antes de crear el catálogo", async () => {
			vi.mocked(getCurrentUser).mockResolvedValue(mockUser);
			vi.mocked(prisma.producto.create).mockResolvedValue(mockProducto);
			let release!: () => void;
			vi.mocked(acquireAccountingTenantLock).mockImplementationOnce(
				() => new Promise<void>((resolve) => { release = resolve; }),
			);
			const pending = createProductoAction(validInput);
			await vi.waitFor(() => expect(acquireAccountingTenantLock).toHaveBeenCalled());
			expect(prisma.producto.create).not.toHaveBeenCalled();
			expect(upsertStockUbicacion).not.toHaveBeenCalled();
			release();
			expect((await pending).success).toBe(true);
		});

		it("crea producto exitosamente con datos válidos", async () => {
			vi.mocked(getCurrentUser).mockResolvedValue(mockUser);
			vi.mocked(prisma.producto.create).mockResolvedValue(mockProducto);

			const result = await createProductoAction(validInput);

			expect(result.success).toBe(true);
			expect(prisma.producto.create).toHaveBeenCalledWith(
				expect.objectContaining({
					data: expect.objectContaining({
						nombre: "Nuevo Producto",
						tenantId: "tenant-test",
					}),
				}),
			);
		});

		it("rechaza una plantilla de variantes que pertenece a otro tenant", async () => {
			vi.mocked(getCurrentUser).mockResolvedValue(mockUser);
			vi.mocked(prisma.productoPlantilla.findFirst).mockResolvedValue(null as never);

			const result = await createProductoAction({ ...validInput, plantillaId: "template-foreign" });

			expect(result.success).toBe(false);
			expect(expectActionFailure(result).error?.code).toBe("NOT_FOUND");
			expect(prisma.productoPlantilla.findFirst).toHaveBeenCalledWith({
				where: { id: "template-foreign", tenantId: "tenant-test" },
				select: { id: true },
			});
			expect(prisma.producto.create).not.toHaveBeenCalled();
		});

	it("alta EAN a cero no registra compra por indicar proveedor", async () => {
		vi.mocked(getCurrentUser).mockResolvedValue(mockUser);
		vi.mocked(prisma.miEmpresa.findUnique).mockResolvedValue({ usaCodigoEan13: true } as never);
		vi.mocked(prisma.vendor.findUnique).mockResolvedValue({ vendorId: "vendor-1", vendorCode: "12" } as never);
		vi.mocked(prisma.categoria.findFirst)
			.mockResolvedValueOnce({ catId: "cat-1", nombre: "Categoría" } as never)
			.mockResolvedValueOnce({ catId: "sub-1", nombre: "Subcategoría", parentId: "cat-1" } as never);
		vi.mocked(prisma.producto.create).mockResolvedValue(mockProducto);

		const result = await createProductoAction({
			...validInput, categoriaId: "cat-1", subcategoriaId: "sub-1", vendorId: "vendor-1",
		});

		expect(result.success).toBe(true);
		expect(upsertStockUbicacion).not.toHaveBeenCalled();
		expect(prisma.gastoCompra.create).not.toHaveBeenCalled();
	});

		it("retorna error de validación si el nombre está vacío", async () => {
			vi.mocked(getCurrentUser).mockResolvedValue(mockUser);

			const result = await createProductoAction({ ...validInput, nombre: "" });

			expect(result.success).toBe(false);
			expect(expectActionFailure(result).error!.code).toBeDefined();
		});

		it("retorna error de validación si el precio es negativo", async () => {
			vi.mocked(getCurrentUser).mockResolvedValue(mockUser);

			const result = await createProductoAction({
				...validInput,
				precioCosto: -10,
			});

			expect(result.success).toBe(false);
			expect(expectActionFailure(result).error!.code).toBeDefined();
		});

		it("rechaza precios asociados a listas de otro tenant", async () => {
			vi.mocked(getCurrentUser).mockResolvedValue(mockUser);
			vi.mocked(prisma.listaPrecio.count).mockResolvedValue(0);

			const result = await createProductoAction({
				...validInput,
				precios: [{ listaPrecioId: "lista-externa", precio: 1250 }],
			});

			expect(result.success).toBe(false);
			expect(expectActionFailure(result).error?.code).toBe("INVALID_PRICE_LIST");
			expect(prisma.producto.create).not.toHaveBeenCalled();
			expect(prisma.listaPrecio.count).toHaveBeenCalledWith({
				where: { id: { in: ["lista-externa"] }, tenantId: "tenant-test" },
			});
		});

		it("alta a cero no crea existencias al indicar almacén y POS", async () => {
			vi.mocked(getCurrentUser).mockResolvedValue(mockUser);
			vi.mocked(prisma.producto.create).mockResolvedValue(mockProducto);
			const result = await createProductoAction({ ...validInput, puntoDeVentaId: "punto-venta-1" });
			expect(result.success).toBe(true);
			expect(upsertStockUbicacion).not.toHaveBeenCalled();
			expect(prisma.producto.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ stock: 0 }) }));
		});
		it.each([false, true])("rechaza stock positivo sin entrada documentada (EAN: %s)", async usaCodigoEan13 => {
			vi.mocked(getCurrentUser).mockResolvedValue(mockUser);
			vi.mocked(prisma.miEmpresa.findUnique).mockResolvedValue({ usaCodigoEan13 } as never);
			const result = await createProductoAction({ ...validInput, stock: 100 });
			expect(result.success).toBe(false);
			expect(expectActionFailure(result).error?.code).toBe("STOCK_INICIAL_REQUIERE_ENTRADA");
			expect(prisma.producto.create).not.toHaveBeenCalled();
			expect(upsertStockUbicacion).not.toHaveBeenCalled();
		});
	});

	// ─── updateProductoAction ─────────────────────

	describe("updateProductoAction", () => {
		const validUpdate = {
			id: "prod-1",
			nombre: "Producto Actualizado",
			precioVenta: 300,
		};

		it("actualiza producto exitosamente", async () => {
			vi.mocked(getCurrentUser).mockResolvedValue(mockUser);
			vi.mocked(prisma.producto.findUnique).mockResolvedValue(mockProducto);
			vi.mocked(prisma.producto.update).mockResolvedValue({
				...mockProducto,
				nombre: "Producto Actualizado",
			});

			const result = await updateProductoAction(validUpdate);

			expect(result.success).toBe(true);
			expect(prisma.producto.update).toHaveBeenCalled();
		});

		it.each([
			{ caso: "#32 saldo legado", stock: 2, bloqueo: { stock: 0 } },
			{ caso: "#32 saldo o reserva por ubicación", stock: 0, bloqueo: {
				stockUbicaciones: { none: { OR: [
					{ cantidad: { not: 0 } }, { cantidadReservada: { not: 0 } },
					{ cantidadDisponible: { not: 0 } },
				] } },
			} },
			{ caso: "#32 saldo o reserva en ubicación hoja", stock: 0, bloqueo: {
				stockUbicacionDetalles: { none: { OR: [
					{ cantidad: { not: 0 } }, { cantidadReservada: { not: 0 } },
					{ cantidadDisponible: { not: 0 } },
				] } },
			} },
			{ caso: "#33 venta histórica por ítem", stock: 0, bloqueo: { ventaItems: { none: {} } } },
			{ caso: "#33 venta histórica sin ítems", stock: 0, bloqueo: { ventas: { none: {} } } },
		])("rechaza el cambio de unidad con $caso", async ({ stock, bloqueo }) => {
			vi.mocked(getCurrentUser).mockResolvedValue(mockUser);
			vi.mocked(prisma.producto.findUnique).mockResolvedValue({ ...mockProducto, stock });
			// Simula el rechazo asíncrono del adaptador sin perder la comprobación del filtro.
			const rechazarSiHayUso = async ({ where }: Parameters<typeof prisma.producto.update>[0]) => {
				if (expect.objectContaining(bloqueo).asymmetricMatch(where)) {
					throw Object.assign(new Error("No coincide el registro"), { code: "P2025" });
				}
				throw new Error("Falta el filtro de concurrencia esperado");
			};
			vi.mocked(prisma.producto.update).mockImplementationOnce(
				rechazarSiHayUso as unknown as typeof prisma.producto.update,
			);

			const result = await updateProductoAction({ ...validUpdate, unidadId: "unidad-nueva" });

			expect(result.success).toBe(false);
			expect(expectActionFailure(result).error?.code).toBe("UNIDAD_BASE_EN_USO");
		});

		it("permite cambiar la unidad de un producto sin saldos ni historial", async () => {
			vi.mocked(getCurrentUser).mockResolvedValue(mockUser);
			vi.mocked(prisma.producto.findUnique).mockResolvedValue({ ...mockProducto, stock: 0 });
			vi.mocked(prisma.producto.update).mockResolvedValue({ ...mockProducto, unidadId: "unidad-nueva" });

			const result = await updateProductoAction({ ...validUpdate, unidadId: "unidad-nueva" });

			expect(result.success).toBe(true);
			expect(prisma.producto.update).toHaveBeenCalledWith(expect.objectContaining({
				data: expect.objectContaining({ unidadId: "unidad-nueva" }),
			}));
		});

		it("permite editar metadatos cuando se reenvía la misma unidad de un producto con stock", async () => {
			vi.mocked(getCurrentUser).mockResolvedValue(mockUser);
			vi.mocked(prisma.producto.findUnique).mockResolvedValue({ ...mockProducto, stock: 2 });
			vi.mocked(prisma.producto.update).mockResolvedValue(mockProducto);

			const result = await updateProductoAction({ ...validUpdate, unidadId: mockProducto.unidadId });

			expect(result.success).toBe(true);
			expect(prisma.producto.update).toHaveBeenCalledWith(expect.objectContaining({
				where: expect.not.objectContaining({ stock: 0 }),
			}));
		});

		it("ignora la fotografía total vigente del stock al editar metadata", async () => {
      vi.mocked(getCurrentUser).mockResolvedValue(mockUser);
      vi.mocked(prisma.producto.findUnique).mockResolvedValue({ ...mockProducto, stock: 4 });
      vi.mocked(prisma.stockUbicacion.findMany).mockResolvedValue([{ productoId: "prod-1", cantidad: 4 }, { productoId: "prod-1", cantidad: 6 }] as never);
      vi.mocked(prisma.producto.update).mockResolvedValue(mockProducto);
      const result = await updateProductoAction({ ...validUpdate, stock: 10 });
      expect(result.success).toBe(true);
      expect(prisma.producto.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.not.objectContaining({ stock: expect.anything() }) }));
      expect(upsertStockUbicacion).not.toHaveBeenCalled();
    });
    it("retorna error si el producto no existe", async () => {
			vi.mocked(getCurrentUser).mockResolvedValue(mockUser);
			vi.mocked(prisma.producto.findUnique).mockResolvedValue(null);

			const result = await updateProductoAction(validUpdate);

			expect(result.success).toBe(false);
			expect(expectActionFailure(result).error!.message).toContain("no encontrado");
		});

		it("rechaza actualizar un producto de otro tenant", async () => {
			vi.mocked(getCurrentUser).mockResolvedValue(mockUser);
			vi.mocked(prisma.producto.findUnique).mockResolvedValue({
				...mockProducto,
				tenantId: "tenant-externo",
			});

			const result = await updateProductoAction(validUpdate);

			expect(result.success).toBe(false);
			expect(expectActionFailure(result).error?.code).toBe("NOT_FOUND");
			expect(prisma.producto.update).not.toHaveBeenCalled();
		});
	});

	// ─── deleteProductoAction ─────────────────────

	describe("deleteProductoAction", () => {
		it("elimina producto exitosamente", async () => {
			vi.mocked(getCurrentUser).mockResolvedValue(mockUser);
			vi.mocked(prisma.producto.findUnique).mockResolvedValue(mockProducto);
			vi.mocked(prisma.producto.delete).mockResolvedValue(mockProducto);

			const result = await deleteProductoAction("prod-1");

			expect(result.success).toBe(true);
			expect(prisma.producto.delete).toHaveBeenCalledWith(
				expect.objectContaining({ where: { id: "prod-1" } }),
			);
		});

		it("retorna error si el producto no existe", async () => {
			vi.mocked(getCurrentUser).mockResolvedValue(mockUser);
			vi.mocked(prisma.producto.findUnique).mockResolvedValue(null);

			const result = await deleteProductoAction("prod-noexiste");

			expect(result.success).toBe(false);
			expect(expectActionFailure(result).error!.message).toContain("no encontrado");
		});

		it("rechaza eliminar un producto de otro tenant", async () => {
			vi.mocked(getCurrentUser).mockResolvedValue(mockUser);
			vi.mocked(prisma.producto.findUnique).mockResolvedValue({
				...mockProducto,
				tenantId: "tenant-externo",
			});

			const result = await deleteProductoAction("prod-1");

			expect(result.success).toBe(false);
			expect(expectActionFailure(result).error?.code).toBe("NOT_FOUND");
			expect(prisma.producto.delete).not.toHaveBeenCalled();
		});
	});

	// ─── Auth requerido ───────────────────────────

	describe("auth requerido", () => {
		it("getProductosAction retorna AUTH_REQUIRED sin usuario", async () => {
			vi.mocked(getCurrentUser).mockResolvedValue(null);

			const result = await getProductosAction();

			expect(result.success).toBe(false);
			expect(expectActionFailure(result).error!.code).toBe("AUTH_REQUIRED");
		});
	});

	// ─── restockProductoAction ─────────────────────

	describe("restockProductoAction", () => {
		const mockProductoCompleto = {
			...mockProducto,
			vendorId: "vendor-1",
			almacenId: "almacen-1",
			categoria: { catId: "cat-1", nombre: "Categoría Test" },
			unidad: { unidadId: "unidad-1", simbolo: "u" },
			vendor: { vendorId: "vendor-1", nombre: "Vendor Test" },
			almacen: { almacenId: "almacen-1", nombre: "Almacén Test" },
			fotos: [],
			esCompuesto: false,
			codigoNegocio: null,
			puntoDeVentaId: null,
			proveedorCodigo: null,
			subcategoriaId: null,
		};

		const mockGastoCompra = {
			gastoCompraId: "gasto-1",
			productoId: "prod-1",
			vendorId: "vendor-1",
			cantidad: 5,
			precioUnitario: 100,
			total: 500,
			fechaCompra: new Date(),
			descripcion: "Restock - Producto Test",
			periodo: "2025-05",
			numeroFactura: null,
			tenantId: "tenant-test",
			createdAt: new Date(),
			updatedAt: new Date(),
		};

		const mockWorkflowResult = {
			needsNewInstance: false,
			originalProductUpdate: {
				id: "prod-1",
				newStock: 55,
				newPrecioCosto: 100,
				newPrecioVenta: 200,
			},
			weightedAverages: {
				costPrice: {
					weightedAverage: 100,
					totalQuantity: 55,
					totalValue: 5500,
				},
				sellingPrice: {
					weightedAverage: 200,
					totalQuantity: 55,
					totalValue: 11000,
				},
			},
		};

		const validRestockInput = {
			idempotencyKey: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
			productoId: "prod-1",
			cantidad: 5,
		};

		// Mock de transacción que simula el callback ejecutándose y retornando lo esperado
		function mockTransaction(_result: unknown) {
			vi.mocked(prisma.$transaction).mockImplementation(
				async (cb: Function, _options?: any) => {
					return cb(mockTx);
				},
			);
		}

		// Cliente de transacción mockeado con todas las operaciones necesarias
		const mockTx = {
			$queryRaw: vi.fn(),
			restockIdempotencia: {
				createMany: vi.fn().mockResolvedValue({ count: 1 }),
				update: vi.fn(),
			},
			stockMoveLine: { upsert: vi.fn().mockResolvedValue({ id: "movimiento-1" }) },
			tenantAccountingPolicy: { findUnique: vi.fn().mockResolvedValue({ functionalCurrencyCode: "CUP" }) },
			moneda: { findUnique: vi.fn().mockResolvedValue({ isActive: true }) },
			lote: { create: vi.fn() },
			stockUbicacionDetalle: { findFirstOrThrow: vi.fn().mockResolvedValue({ id: "detalle-1", cantidad: 55, cantidadReservada: 0, cantidadDisponible: 55, updatedAt: new Date() }) },
			producto: {
				findUnique: vi.fn(),
				update: vi.fn(),
				create: vi.fn(),
			},
			gastoCompra: {
				create: vi.fn(),
			},
			compraProducto: {
				create: vi.fn(),
				update: vi.fn(),
			},
			tipoPago: {
				findFirst: vi.fn(),
			},
			precioProducto: {
				findMany: vi.fn(),
			},
			cuentaBancaria: {
				findUnique: vi.fn(),
				findFirst: vi.fn(),
				update: vi.fn(),
			},
			reconciliacionGasto: {
				create: vi.fn(),
			},
			cuentaPorPagar: {
				create: vi.fn(),
			},
			stockUbicacion: {
				findMany: vi.fn().mockResolvedValue([{ productoId: "prod-1", cantidad: 50 }]),
				upsert: vi.fn(),
			},
		};

		beforeEach(() => {
			vi.clearAllMocks();
			vi.mocked(getCurrentUser).mockResolvedValue(mockUser);
			vi.mocked(upsertStockUbicacion).mockImplementation(async (_tx, opts) => {
				if (opts.modo === "increment") opts.onDetalleDelta?.("hoja-1", opts.delta);
			});
			mockTx.producto.findUnique.mockResolvedValue(mockProductoCompleto);
			mockTransaction(undefined);
			vi.mocked(executeProductInstanceCreationWorkflow).mockReturnValue(
				mockWorkflowResult,
			);
		});

		// ── 3.7: Payload inválido → VALIDATION_ERROR ──

		it("retorna VALIDATION_ERROR si productoId está vacío", async () => {
			const result = await restockProductoAction({
				...validRestockInput,
				productoId: "",
				cantidad: 5,
			});

			expect(result.success).toBe(false);
			expect(expectActionFailure(result).error!.code).toBe("VALIDATION_ERROR");
		});

		it("retorna VALIDATION_ERROR si cantidad es 0", async () => {
			const result = await restockProductoAction({
				...validRestockInput,
				productoId: "prod-1",
				cantidad: 0,
			});

			expect(result.success).toBe(false);
			expect(expectActionFailure(result).error!.code).toBe("VALIDATION_ERROR");
		});

		it("retorna VALIDATION_ERROR con tipoRestock inválido", async () => {
			const result = await restockProductoAction({
				...validRestockInput,
				productoId: "prod-1",
				cantidad: 1,
				tipoRestock: "modo_invalido" as any,
			});

			expect(result.success).toBe(false);
			expect(expectActionFailure(result).error!.code).toBe("VALIDATION_ERROR");
		});

		it("bloquea restock a crédito cuando Basic no puede crear nuevas CxP", async () => {
			vi.mocked(getCurrentUser).mockResolvedValue({
				...mockUser,
				role: "regularUser",
				permissions: new Set(["inventario.productos.restock"]),
				planFeatures: { contabilidad: true, restock: true, "cuentas-pagar": false },
			} as AuthenticatedUser);

			const result = await restockProductoAction({
				...validRestockInput,
				formaPago: "PAGO_PARCIAL",
				estado: "PENDIENTE",
			});

			expect(result.success).toBe(false);
			expect(expectActionFailure(result).error?.code).toBe("FEATURE_NOT_AVAILABLE");
			expect(prisma.producto.findUnique).not.toHaveBeenCalled();
			expect(prisma.$transaction).not.toHaveBeenCalled();
		});

		// ── 3.6: Producto no existe → NOT_FOUND ──

		it("retorna NOT_FOUND si el producto no existe", async () => {
			mockTx.producto.findUnique.mockResolvedValue(null);

			const result = await restockProductoAction(validRestockInput);

			expect(result.success).toBe(false);
			expect(expectActionFailure(result).error!.code).toBe("NOT_FOUND");
			expect(expectActionFailure(result).error!.message).toContain("no encontrado");
		});

		// ── 3.2: Restock simple (solo cantidad) ──

		it("restock simple: incrementa stock y actualiza StockUbicacion", async () => {
			vi.mocked(prisma.producto.update).mockResolvedValue({
				...mockProductoCompleto,
				stock: 55,
			});
			mockTx.producto.update.mockResolvedValue({
				...mockProductoCompleto,
				stock: 55,
			});
			mockTx.gastoCompra.create.mockResolvedValue(mockGastoCompra);
			mockTx.compraProducto.create.mockResolvedValue({
				compraProductoId: "compra-1",
			});
			// Proveer cuenta para que el flujo PAGO_COMPLETO por defecto funcione
			mockTx.tipoPago.findFirst.mockResolvedValue({
				tipoId: "tipo-1",
				cuentaDefecto: "cuenta-1",
			});
			mockTx.cuentaBancaria.findUnique.mockResolvedValue({
				cuentaId: "cuenta-1",
				moneda: "CUP",
				isActive: true,
			});
			mockTx.reconciliacionGasto.create.mockResolvedValue({});
			mockTx.cuentaBancaria.update.mockResolvedValue({});

			mockTransaction({
				producto: { ...mockProductoCompleto, stock: 55 },
				gastoCompra: mockGastoCompra,
				newProductInstance: null,
				compraProducto: { compraProductoId: "compra-1" },
				workflowResult: mockWorkflowResult,
			});

			const result = await restockProductoAction(validRestockInput);

			expect(result.success).toBe(true);
			expect(expectActionSuccess(result).data).toBeDefined();
			expect(expectActionSuccess(result).data!.producto.stock).toBe(55);
			expect(expectActionSuccess(result).data!.gastoCompra.cantidad).toBe(5);
			expect(mockTx.producto.update).toHaveBeenCalledWith({
				where: { id: "prod-1" },
				data: { stock: 55 },
				include: expect.any(Object),
			});
			expect(upsertStockUbicacion).toHaveBeenCalledWith(
				mockTx,
				expect.objectContaining({
					productoId: "prod-1",
					tipoUbicacion: "almacen",
					ubicacionId: "almacen-1",
					modo: "increment",
					delta: 5,
				}),
			);
			expect(upsertStockUbicacion).not.toHaveBeenCalledWith(
				mockTx,
				expect.objectContaining({
					productoId: "prod-1",
					tipoUbicacion: "almacen",
					ubicacionId: "almacen-1",
					modo: "set",
					valor: 55,
				}),
			);
		});

		// ── 3.3: Restock con PAGO_COMPLETO ──

		it("PAGO_COMPLETO: crea GastoCompra PAGADA y decrementa cuenta", async () => {
			mockTx.producto.update.mockResolvedValue({
				...mockProductoCompleto,
				stock: 60,
			});
			mockTx.gastoCompra.create.mockResolvedValue({
				...mockGastoCompra,
				gastoCompraId: "gasto-pago-1",
			});
			mockTx.compraProducto.create.mockResolvedValue({
				compraProductoId: "compra-pago-1",
			});
			mockTx.tipoPago.findFirst.mockResolvedValue({
				tipoId: "tipo-1",
				cuentaDefecto: "cuenta-1",
			});
			mockTx.cuentaBancaria.findUnique.mockResolvedValue({
				cuentaId: "cuenta-1",
				moneda: "CUP",
				isActive: true,
				tipoCuenta: "BANCOS",
			});
			mockTx.reconciliacionGasto.create.mockImplementation(async ({ data }: any) => ({
				...data,
				reconciliacionId: "reconciliacion-restock-1",
				fechaReconciliacion: new Date("2026-11-02T12:00:00.000Z"),
			}));
			mockTx.cuentaBancaria.update.mockResolvedValue({});

			mockTransaction({
				producto: { ...mockProductoCompleto, stock: 60 },
				gastoCompra: {
					...mockGastoCompra,
					gastoCompraId: "gasto-pago-1",
				},
				newProductInstance: null,
				compraProducto: { compraProductoId: "compra-pago-1" },
				workflowResult: mockWorkflowResult,
			});

			const result = await restockProductoAction({
				...validRestockInput,
				productoId: "prod-1",
				cantidad: 10,
				precioCosto: 100,
				formaPago: "PAGO_COMPLETO",
				estado: "PAGADA",
				cuentaId: "cuenta-1",
			});

			expect(result.success).toBe(true);
			// Verificar que se llamó a reconcile y update de cuenta
			expect(mockTx.reconciliacionGasto.create).toHaveBeenCalled();
			expect(mockTx.cuentaBancaria.update).toHaveBeenCalled();
			expect(formalPostingMocks.emitSettlement).toHaveBeenCalledWith(
				mockTx,
				expect.objectContaining({ tenantId: "tenant-test", userId: "user-test-1" }),
				expect.objectContaining({
					tipo: "PAGO_CXP",
					reconciliacion: expect.objectContaining({
						reconciliacionId: "reconciliacion-restock-1",
						moneda: "CUP",
						functionalCurrency: "CUP",
						fxEvidenceFingerprint: expect.any(String),
					}),
					treasuryAccountType: "BANCOS",
					referencia: "gasto-pago-1",
				}),
			);
		});

		// ── 3.4: Restock con PAGO_PARCIAL ──

		it("PAGO_PARCIAL: crea CuentaPorPagar y NO decrementa cuenta", async () => {
			mockTx.producto.update.mockResolvedValue({
				...mockProductoCompleto,
				stock: 60,
			});
			mockTx.gastoCompra.create.mockResolvedValue({
				...mockGastoCompra,
				gastoCompraId: "gasto-parcial-1",
			});
			mockTx.compraProducto.create.mockResolvedValue({
				compraProductoId: "compra-parcial-1",
			});
			mockTx.tipoPago.findFirst.mockResolvedValue(null);
			mockTx.cuentaBancaria.findUnique.mockResolvedValue(null);
			mockTx.cuentaPorPagar.create.mockResolvedValue({
				cuentaPorPagarId: "cpp-1",
				montoDeuda: 500,
				saldoPendiente: 500,
				estado: "PENDIENTE",
			});

			mockTransaction({
				producto: { ...mockProductoCompleto, stock: 60 },
				gastoCompra: {
					...mockGastoCompra,
					gastoCompraId: "gasto-parcial-1",
				},
				newProductInstance: null,
				compraProducto: { compraProductoId: "compra-parcial-1" },
				workflowResult: mockWorkflowResult,
			});

			const result = await restockProductoAction({
				...validRestockInput,
				productoId: "prod-1",
				cantidad: 10,
				precioCosto: 50,
				formaPago: "PAGO_PARCIAL",
				estado: "PENDIENTE",
			});

			expect(result.success).toBe(true);
			// NO debe llamar reconciliacion ni update de cuenta
			expect(mockTx.reconciliacionGasto.create).not.toHaveBeenCalled();
			expect(mockTx.cuentaBancaria.update).not.toHaveBeenCalled();
			// Debe crear CuentaPorPagar
			expect(mockTx.cuentaPorPagar.create).toHaveBeenCalledWith(
				expect.objectContaining({
					data: expect.objectContaining({
						estado: "PENDIENTE",
					}),
				}),
			);
			expect(formalPostingMocks.emitSettlement).not.toHaveBeenCalled();
		});

		// ── 3.5: Restock con moneda extranjera ──

		it("moneda extranjera: maneja conversión de moneda correctamente", async () => {
			mockTx.producto.update.mockResolvedValue({
				...mockProductoCompleto,
				stock: 55,
			});
			mockTx.gastoCompra.create.mockResolvedValue({
				...mockGastoCompra,
				gastoCompraId: "gasto-usd-1",
				precioUnitario: 1200,
				total: 6000, // 5 * 50 USD * 24 CUP/USD
			});
			mockTx.compraProducto.create.mockResolvedValue({
				compraProductoId: "compra-usd-1",
			});
			mockTx.tipoPago.findFirst.mockResolvedValue({
				tipoId: "tipo-1",
				cuentaDefecto: "cuenta-1",
			});
			mockTx.cuentaBancaria.findUnique.mockResolvedValue({
				cuentaId: "cuenta-1",
				moneda: "CUP",
				isActive: true,
				tipoCuenta: "EFECTIVO",
			});
			mockTx.reconciliacionGasto.create.mockImplementation(async ({ data }: any) => ({
				...data,
				reconciliacionId: "reconciliacion-usd-1",
			}));
			mockTx.cuentaBancaria.update.mockResolvedValue({});

			mockTransaction({
				producto: { ...mockProductoCompleto, stock: 55 },
				gastoCompra: {
					...mockGastoCompra,
					gastoCompraId: "gasto-usd-1",
					total: 6000,
				},
				newProductInstance: null,
				compraProducto: { compraProductoId: "compra-usd-1" },
				workflowResult: mockWorkflowResult,
			});

			const result = await restockProductoAction({
				...validRestockInput,
				productoId: "prod-1",
				cantidad: 5,
				precioCosto: 1200,
				formaPago: "PAGO_COMPLETO",
				moneda: "USD",
				tasaCambio: 24,
				montoConvertido: 6000,
				monedaOriginal: "USD",
				montoOriginal: 250,
			});

			expect(result.success).toBe(true);
			// Verificar que la reconciliación usa datos de moneda extranjera
			expect(mockTx.reconciliacionGasto.create).toHaveBeenCalledWith(
				expect.objectContaining({
					data: expect.objectContaining({
						moneda: "USD",
						tasaCambio: 24,
						montoConvertido: 6000,
						functionalCurrency: "CUP",
						fxEvidenceFingerprint: expect.any(String),
					}),
				}),
			);
			// El saldo se decrementa con el valor funcional persistido (6000 CUP)
			expect(mockTx.cuentaBancaria.update).toHaveBeenCalledWith(
				expect.objectContaining({
					data: { saldo: { decrement: 6000 } },
				}),
			);
			expect(formalPostingMocks.emitSettlement).toHaveBeenCalledWith(
				mockTx,
				expect.objectContaining({ tenantId: "tenant-test", userId: "user-test-1" }),
				expect.objectContaining({
					tipo: "PAGO_CXP",
					reconciliacion: expect.objectContaining({
						reconciliacionId: "reconciliacion-usd-1",
						monto: 250,
						moneda: "USD",
						montoConvertido: 6000,
						tasaCambio: 24,
						fxEvidenceFingerprint: expect.any(String),
					}),
					treasuryAccountType: "EFECTIVO",
				}),
			);
		});

		it("rechaza una conversión FX inconsistente antes de registrar tesorería", async () => {
			mockTx.producto.update.mockResolvedValue({ ...mockProductoCompleto, stock: 55 });
			mockTx.gastoCompra.create.mockResolvedValue({
				...mockGastoCompra,
				gastoCompraId: "gasto-fx-invalid-1",
			});
			mockTx.compraProducto.create.mockResolvedValue({ compraProductoId: "compra-fx-invalid-1" });
			mockTx.tipoPago.findFirst.mockResolvedValue({ tipoId: "tipo-1", cuentaDefecto: "cuenta-1" });
			mockTx.cuentaBancaria.findUnique.mockResolvedValue({
				cuentaId: "cuenta-1",
				moneda: "CUP",
				isActive: true,
				tipoCuenta: "BANCOS",
			});
			mockTransaction({});

			const result = await restockProductoAction({
				...validRestockInput,
				productoId: "prod-1",
				cantidad: 5,
				precioCosto: 50,
				formaPago: "PAGO_COMPLETO",
				moneda: "USD",
				tasaCambio: 24,
				montoConvertido: 1200,
				monedaOriginal: "USD",
				montoOriginal: 250,
			});

			expect(result.success).toBe(false);
			expect(expectActionFailure(result).error?.code).toBe("INCONSISTENT_CONVERSION");
			expect(mockTx.reconciliacionGasto.create).not.toHaveBeenCalled();
			expect(mockTx.cuentaBancaria.update).not.toHaveBeenCalled();
			expect(formalPostingMocks.emitSettlement).not.toHaveBeenCalled();
		});

		it("falla el restock si no se puede postear el pago formal", async () => {
			mockTx.producto.update.mockResolvedValue({ ...mockProductoCompleto, stock: 55 });
			mockTx.gastoCompra.create.mockResolvedValue({
				...mockGastoCompra,
				gastoCompraId: "gasto-posting-failure-1",
			});
			mockTx.compraProducto.create.mockResolvedValue({ compraProductoId: "compra-posting-failure-1" });
			mockTx.tipoPago.findFirst.mockResolvedValue({ tipoId: "tipo-1", cuentaDefecto: "cuenta-1" });
			mockTx.cuentaBancaria.findUnique.mockResolvedValue({
				cuentaId: "cuenta-1",
				moneda: "CUP",
				isActive: true,
				tipoCuenta: "BANCOS",
			});
			mockTx.reconciliacionGasto.create.mockResolvedValue({
				reconciliacionId: "reconciliacion-posting-failure-1",
				monto: 500,
				moneda: "CUP",
				fechaReconciliacion: new Date(),
				montoConvertido: 500,
				functionalCurrency: "CUP",
				fxEvidenceFingerprint: "fingerprint-cup",
			});
			mockTx.cuentaBancaria.update.mockResolvedValue({});
			formalPostingMocks.emitSettlement.mockRejectedValueOnce(new Error("posting failed"));
			mockTransaction({});

			const result = await restockProductoAction({
				...validRestockInput,
				productoId: "prod-1",
				cantidad: 5,
				precioCosto: 100,
				formaPago: "PAGO_COMPLETO",
				cuentaId: "cuenta-1",
			});

			expect(result.success).toBe(false);
			expect(expectActionFailure(result).error?.message).toBe("Error interno del servidor");
			expect(formalPostingMocks.emitSettlement).toHaveBeenCalledTimes(1);
		});

		// ── 3.8: tipoRestock = nueva_instancia ──

		it("tipoRestock nueva_instancia: crea nuevo producto y aplica restock a copia", async () => {
			const mockNewInstance = {
				...mockProductoCompleto,
				id: "prod-new-1",
				nombre: "Producto Test",
				stock: 5,
				precioCosto: 120,
				precioVenta: 180,
				vendorId: "vendor-1",
				almacenId: "almacen-1",
				codigoInterno: null,
				categoriaId: "cat-1",
				categoria: { catId: "cat-1", nombre: "Categoría Test" },
				unidad: { unidadId: "unidad-1", simbolo: "u" },
				vendor: { vendorId: "vendor-1", nombre: "Vendor Test" },
				almacen: { almacenId: "almacen-1", nombre: "Almacén Test" },
			};

			const newInstanceWorkflow = {
				needsNewInstance: true,
				reason: "both_prices_changed" as const,
				originalProductUpdate: {
					id: "prod-1",
					newStock: 50, // original no cambia
					newPrecioCosto: 100,
					newPrecioVenta: 200,
				},
				newInstance: {
					data: {
						nombre: "Producto Test",
						descripcion: null,
						codigoInterno: null,
						precioCosto: 120,
						precioVenta: 180,
						stock: 5,
						stockMinimo: 10,
						fotos: [],
						categoriaId: "cat-1",
						unidadId: "unidad-1",
						vendorId: "vendor-1",
						almacenId: "almacen-1",
						puntoDeVentaId: null,
					},
					stock: 5,
					linking: {
						originalProductId: "prod-1",
						newProductId: "temp-id",
						sharedAttributes: {
							nombre: "Producto Test",
							categoriaId: "cat-1",
							vendorId: "vendor-1",
							almacenId: "almacen-1",
							puntoDeVentaId: null,
						},
						linkingType: "price_variant" as const,
						createdAt: new Date().toISOString(),
					},
				},
				weightedAverages: mockWorkflowResult.weightedAverages,
			};

			vi.mocked(executeProductInstanceCreationWorkflow).mockReturnValue(
				newInstanceWorkflow,
			);
			mockTx.producto.create.mockResolvedValue(mockNewInstance);
			mockTx.gastoCompra.create.mockResolvedValue({
				...mockGastoCompra,
				productoId: "prod-new-1",
				gastoCompraId: "gasto-new-1",
			});
			mockTx.compraProducto.create.mockResolvedValue({
				compraProductoId: "compra-new-1",
			});
			// Mockear precios originales para copiar a nueva instancia
			mockTx.precioProducto.findMany.mockResolvedValue([
				{ listaPrecioId: "lp-1", precio: 150 },
				{ listaPrecioId: "lp-2", precio: 200 },
			]);
			// Proveer cuenta para flujo PAGO_COMPLETO
			mockTx.tipoPago.findFirst.mockResolvedValue({
				tipoId: "tipo-1",
				cuentaDefecto: "cuenta-1",
			});
			mockTx.cuentaBancaria.findUnique.mockResolvedValue({
				cuentaId: "cuenta-1",
				moneda: "CUP",
				isActive: true,
			});
			mockTx.reconciliacionGasto.create.mockResolvedValue({});
			mockTx.cuentaBancaria.update.mockResolvedValue({});
			mockTx.cuentaPorPagar.create.mockResolvedValue({});
			// También mockear findUnique dentro de la transacción (para re-fetch del original)
			mockTx.producto.findUnique.mockResolvedValue(mockProductoCompleto);

			mockTransaction({
				producto: mockNewInstance,
				gastoCompra: {
					...mockGastoCompra,
					productoId: "prod-new-1",
					gastoCompraId: "gasto-new-1",
				},
				newProductInstance: mockNewInstance,
				compraProducto: { compraProductoId: "compra-new-1" },
				workflowResult: newInstanceWorkflow,
			});

			const result = await restockProductoAction({
				...validRestockInput,
				productoId: "prod-1",
				cantidad: 5,
				precioCosto: 120,
				precioVenta: 180,
				tipoRestock: "nueva_instancia",
			});

			expect(result.success).toBe(true);
			// El producto retornado debe ser la nueva instancia
			expect(expectActionSuccess(result).data!.producto.id).toBe("prod-new-1");
			// Debe haber creado la nueva instancia
			expect(mockTx.producto.create).toHaveBeenCalledWith(expect.objectContaining({
				data: expect.objectContaining({ codigoInterno: null, productoPadreId: "prod-1" }),
			}));
			// NO debe haber actualizado el original
			expect(mockTx.producto.update).not.toHaveBeenCalled();
		});

		// ── Auth / Tenant ──

		it("retorna AUTH_REQUIRED sin usuario autenticado", async () => {
			vi.mocked(getCurrentUser).mockResolvedValue(null);

			const result = await restockProductoAction(validRestockInput);

			expect(result.success).toBe(false);
			expect(expectActionFailure(result).error!.code).toBe("AUTH_REQUIRED");
		});
	});
});
