import { describe, it, expect, vi, beforeEach } from "vitest";
import { getProductosPorUbicacion } from "./productos-ubicacion";
import type { ProductoConStock } from "@/lib/api/productos-ubicacion";

// Mocks
vi.mock("@/lib/api/client", () => ({
	getAuthenticatedContext: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
	default: {
		puntoDeVenta: { findFirst: vi.fn() },
		almacen: { findFirst: vi.fn() },
		producto: { findMany: vi.fn() },
		precioProducto: { findMany: vi.fn() },
		cliente: { findFirst: vi.fn() },
		listaPrecio: { findFirst: vi.fn() },
		stockUbicacion: { findMany: vi.fn() },
		transferencia: { aggregate: vi.fn() },
		ventaItem: { aggregate: vi.fn() },
		venta: { aggregate: vi.fn() },
	},
}));

// Mock getStockPorUbicacionBatch internally calls stockUbicacion.findMany

import { getAuthenticatedContext } from "@/lib/api/client";
import prisma from "@/lib/prisma";
import { ServerActionError } from "./errors";

describe("getProductosPorUbicacion", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		vi.mocked(getAuthenticatedContext).mockResolvedValue({ userId: "user-1", tenantId: "tenant-1" });
		// Default: el tenant no tiene lista default marcada (LP-1.2).
		vi.mocked(prisma.listaPrecio.findFirst).mockResolvedValue(null as any);
	});

	it("should throw ServerActionError when location not found", async () => {
		vi.mocked(prisma.puntoDeVenta.findFirst).mockResolvedValue(null);
		vi.mocked(prisma.almacen.findFirst).mockResolvedValue(null);

		try {
			await getProductosPorUbicacion("invalid-id");
			expect.unreachable("Should have thrown");
		} catch (error) {
			expect(error).toBeInstanceOf(ServerActionError);
			expect((error as ServerActionError).status).toBe(404);
		}
	});

	it("should return products for punto de venta using StockUbicacion when populated", async () => {
		const mockPV = { pvId: "pv-1", listaPrecioId: "lp-1" };
		const mockProducts = [
			{
				id: "prod-1",
				nombre: "Producto 1",
				descripcion: "Desc",
				precioCosto: 100,
				precioVenta: 150,
				stock: 10,
				fotos: [],
				categoriaId: "cat-1",
				unidadId: "und-1",
				vendorId: "v-1",
				createdAt: new Date(),
				updatedAt: new Date(),
				categoria: { catId: "cat-1", nombre: "Categoria" },
				unidad: { unidadId: "und-1", nombre: "Unidad", simbolo: "U" },
				unidadesConversion: [{
					unidadId: "und-caja",
					factorAStock: { toString: () => "12.00000000" },
					unidad: { unidadId: "und-caja", nombre: "Caja", simbolo: "cj" },
				}],
				vendor: { vendorId: "v-1", nombre: "Vendor" },
			},
		];

		vi.mocked(prisma.puntoDeVenta.findFirst).mockResolvedValue(mockPV as any);
		vi.mocked(prisma.producto.findMany).mockResolvedValue(mockProducts as any);
		vi.mocked(prisma.precioProducto.findMany).mockResolvedValue([
			{ productoId: "prod-1", listaPrecioId: "lp-1", precio: 160 },
		] as any);
		// StockUbicacion materializada para el PV via batch query
		vi.mocked(prisma.stockUbicacion.findMany).mockResolvedValue([
			{
				productoId: "prod-1",
				cantidad: 12,
				cantidadReservada: 0,
				cantidadDisponible: 12,
			},
		] as any);

		const result = await getProductosPorUbicacion("pv-1");

		expect(result).toHaveLength(1);
		expect(result[0].id).toBe("prod-1");
		expect(result[0].stockEnUbicacion).toBe(12);
		expect(result[0].precioVentaResuelto).toBe(160);
		expect(result[0].precioFuente).toBe("LISTA");
		expect(result[0].unidadesConversion).toEqual([{
			unidadId: "und-caja",
			factorAStock: "12.00000000",
			unidad: { unidadId: "und-caja", nombre: "Caja", simbolo: "cj" },
		}]);
		// Todas las lecturas van scoped al tenant del contexto
		expect(prisma.puntoDeVenta.findFirst).toHaveBeenCalledWith(
			expect.objectContaining({
				where: expect.objectContaining({ pvId: "pv-1", tenantId: "tenant-1" }),
			}),
		);
		expect(prisma.producto.findMany).toHaveBeenCalledWith(
			expect.objectContaining({
				where: expect.objectContaining({ tenantId: "tenant-1" }),
			}),
		);
	});

	it("R32 #238 muestra solo disponibilidad vendible en ubicación y conserva stock global", async () => {
        vi.mocked(prisma.puntoDeVenta.findFirst).mockResolvedValue({ pvId: "pv-1", listaPrecioId: null } as never);
        vi.mocked(prisma.producto.findMany).mockResolvedValue([
            { id: "prod-parcial", precioVenta: 150, stock: 20 },
            { id: "prod-reservado", precioVenta: 150, stock: 15 },
            { id: "prod-libre", precioVenta: 150, stock: 6 },
        ] as never);
        vi.mocked(prisma.stockUbicacion.findMany).mockResolvedValue([
            { productoId: "prod-parcial", cantidad: 5, cantidadReservada: 2, cantidadDisponible: 3 },
            { productoId: "prod-reservado", cantidad: 5, cantidadReservada: 5, cantidadDisponible: 0 },
            { productoId: "prod-libre", cantidad: 6, cantidadReservada: 0, cantidadDisponible: 6 },
        ] as never);
        const result = await getProductosPorUbicacion("pv-1");
        expect(result.map(({ id, stock, stockEnUbicacion }) => ({ id, stock, stockEnUbicacion }))).toEqual([
            { id: "prod-parcial", stock: 20, stockEnUbicacion: 3 },
            { id: "prod-libre", stock: 6, stockEnUbicacion: 6 },
        ]);
    });

	it("retorna 0 en stockEnUbicacion cuando no existe StockUbicacion (stock=0)", async () => {
		const mockPV = { pvId: "pv-1", listaPrecioId: "lp-1" };
		const mockProducts = [
			{
				id: "prod-2",
				nombre: "Producto 2",
				descripcion: null,
				precioCosto: 50,
				precioVenta: 80,
				stock: 0,
				fotos: [],
				categoriaId: "cat-1",
				unidadId: "und-1",
				vendorId: "v-1",
				createdAt: new Date(),
				updatedAt: new Date(),
				categoria: { catId: "cat-1", nombre: "Cat" },
				unidad: { unidadId: "und-1", nombre: "Unidad", simbolo: "U" },
				vendor: null,
			},
		];

		vi.mocked(prisma.puntoDeVenta.findFirst).mockResolvedValue(mockPV as any);
		vi.mocked(prisma.producto.findMany).mockResolvedValue(mockProducts as any);
		vi.mocked(prisma.precioProducto.findMany).mockResolvedValue([] as any);
		// StockUbicacion vacío (findMany returns []) → 0 (sin fallback dinámico)
		vi.mocked(prisma.stockUbicacion.findMany).mockResolvedValue([]);

		const result = await getProductosPorUbicacion("pv-1");

		// Con stockEnUbicacion = 0, el producto es filtrado por > 0
		expect(result).toHaveLength(0);
	});

	it("should return products for almacen location with StockUbicacion", async () => {
		const mockAlmacen = { almacenId: "alm-1", nombre: "Almacen 1" };
		const mockProducts = [
			{
				id: "prod-1",
				nombre: "Producto 1",
				descripcion: null,
				precioCosto: 100,
				precioVenta: 150,
				stock: 50,
				fotos: [],
				categoriaId: "cat-1",
				unidadId: "und-1",
				vendorId: "v-1",
				createdAt: new Date(),
				updatedAt: new Date(),
				categoria: { catId: "cat-1", nombre: "Cat" },
				unidad: { unidadId: "und-1", nombre: "Unidad", simbolo: "U" },
				vendor: null,
			},
		];

		vi.mocked(prisma.puntoDeVenta.findFirst).mockResolvedValue(null);
		vi.mocked(prisma.almacen.findFirst).mockResolvedValue(mockAlmacen as any);
		vi.mocked(prisma.producto.findMany).mockResolvedValue(mockProducts as any);
		vi.mocked(prisma.precioProducto.findMany).mockResolvedValue([] as any);
		// StockUbicacion poblado para el almacén
		vi.mocked(prisma.stockUbicacion.findMany).mockResolvedValue([
			{
				productoId: "prod-1",
				cantidad: 55,
				cantidadReservada: 0,
				cantidadDisponible: 55,
			},
		] as any);

		const result = await getProductosPorUbicacion("alm-1");

		expect(result).toHaveLength(1);
		expect(result[0].id).toBe("prod-1");
		expect(result[0].stockEnUbicacion).toBe(55);
		expect(result[0].precioFuente).toBe("BASE");
	});

	it("should return correct type ProductoConStock[]", async () => {
		const mockPV = { pvId: "pv-1", listaPrecioId: null };
		const mockProducts = [
			{
				id: "prod-1",
				nombre: "Test",
				descripcion: null,
				precioCosto: 50,
				precioVenta: 80,
				stock: 5,
				fotos: [],
				categoriaId: "cat-1",
				unidadId: "und-1",
				vendorId: "v-1",
				createdAt: new Date(),
				updatedAt: new Date(),
				categoria: null,
				unidad: null,
				vendor: null,
			},
		];

		// Mock StockUbicacion con datos para evitar caer en el fallback dinámico
		vi.mocked(prisma.puntoDeVenta.findFirst).mockResolvedValue(mockPV as any);
		vi.mocked(prisma.producto.findMany).mockResolvedValue(mockProducts as any);
		vi.mocked(prisma.precioProducto.findMany).mockResolvedValue([]);
		vi.mocked(prisma.stockUbicacion.findMany).mockResolvedValue([
			{
				productoId: "prod-1",
				cantidad: 5,
				cantidadReservada: 0,
				cantidadDisponible: 5,
			},
		] as any);

		const result: ProductoConStock[] = await getProductosPorUbicacion("pv-1");
		expect(Array.isArray(result)).toBe(true);
	});

	it("filtra productos con stock>0 cuando no existe StockUbicacion (stockEnUbicacion=0)", async () => {
		const mockPV = { pvId: "pv-1", listaPrecioId: null };
		const mockProducts = [
			{
				id: "prod-3",
				nombre: "Producto 3",
				descripcion: null,
				precioCosto: 50,
				precioVenta: 80,
				stock: 10,
				fotos: [],
				categoriaId: "cat-1",
				unidadId: "und-1",
				vendorId: "v-1",
				createdAt: new Date(),
				updatedAt: new Date(),
				categoria: null,
				unidad: null,
				vendor: null,
			},
		];

		vi.mocked(prisma.puntoDeVenta.findFirst).mockResolvedValue(mockPV as any);
		vi.mocked(prisma.producto.findMany).mockResolvedValue(mockProducts as any);
		vi.mocked(prisma.precioProducto.findMany).mockResolvedValue([]);
		// Sin StockUbicacion: el stock del producto no cuenta como stock en ubicación
		vi.mocked(prisma.stockUbicacion.findMany).mockResolvedValue([]);

		const result = await getProductosPorUbicacion("pv-1");

		expect(result).toHaveLength(0);
	});

	it("con clienteId incluye en precios las entradas de la lista del PV y la del cliente", async () => {
		const mockPV = { pvId: "pv-1", listaPrecioId: "lp-pv" };
		const mockProducts = [
			{
				id: "prod-1",
				nombre: "Producto 1",
				descripcion: null,
				precioCosto: 100,
				precioVenta: 150,
				stock: 10,
				fotos: [],
				categoriaId: "cat-1",
				unidadId: "und-1",
				vendorId: "v-1",
				createdAt: new Date(),
				updatedAt: new Date(),
				categoria: null,
				unidad: null,
				vendor: null,
			},
		];

		vi.mocked(prisma.puntoDeVenta.findFirst).mockResolvedValue(mockPV as any);
		vi.mocked(prisma.cliente.findFirst).mockResolvedValue({
			clienteId: "cli-1",
			listaPrecioId: "lp-cli",
		} as any);
		vi.mocked(prisma.producto.findMany).mockResolvedValue(mockProducts as any);
		vi.mocked(prisma.precioProducto.findMany).mockResolvedValue([
			{ productoId: "prod-1", listaPrecioId: "lp-pv", precio: 160 },
			{ productoId: "prod-1", listaPrecioId: "lp-cli", precio: 140 },
		] as any);
		vi.mocked(prisma.stockUbicacion.findMany).mockResolvedValue([
			{
				productoId: "prod-1",
				cantidad: 12,
				cantidadReservada: 0,
				cantidadDisponible: 12,
			},
		] as any);

		const result = await getProductosPorUbicacion("pv-1", "cli-1");

		expect(result).toHaveLength(1);
		// precioVentaResuelto sigue saliendo de la lista del PV
		expect(result[0].precioVentaResuelto).toBe(160);
		// pero el array precios trae ambas listas para que la UI aplique la del cliente
		expect(result[0].precios).toEqual(
			expect.arrayContaining([
				{ listaPrecioId: "lp-pv", precio: 160 },
				{ listaPrecioId: "lp-cli", precio: 140 },
			]),
		);
		// El lookup del cliente va scoped al tenant del contexto
		expect(prisma.cliente.findFirst).toHaveBeenCalledWith(
			expect.objectContaining({
				where: expect.objectContaining({ clienteId: "cli-1" }),
			}),
		);
	});

	it("sin clienteId el array precios solo trae entradas de la lista del PV", async () => {
		const mockPV = { pvId: "pv-1", listaPrecioId: "lp-1" };
		const mockProducts = [
			{
				id: "prod-1",
				nombre: "Producto 1",
				descripcion: null,
				precioCosto: 100,
				precioVenta: 150,
				stock: 10,
				fotos: [],
				categoriaId: "cat-1",
				unidadId: "und-1",
				vendorId: "v-1",
				createdAt: new Date(),
				updatedAt: new Date(),
				categoria: null,
				unidad: null,
				vendor: null,
			},
		];

		vi.mocked(prisma.puntoDeVenta.findFirst).mockResolvedValue(mockPV as any);
		vi.mocked(prisma.producto.findMany).mockResolvedValue(mockProducts as any);
		vi.mocked(prisma.precioProducto.findMany).mockResolvedValue([
			{ productoId: "prod-1", listaPrecioId: "lp-1", precio: 160 },
		] as any);
		vi.mocked(prisma.stockUbicacion.findMany).mockResolvedValue([
			{
				productoId: "prod-1",
				cantidad: 12,
				cantidadReservada: 0,
				cantidadDisponible: 12,
			},
		] as any);

		const result = await getProductosPorUbicacion("pv-1");

		expect(result).toHaveLength(1);
		expect(result[0].precios).toEqual([{ listaPrecioId: "lp-1", precio: 160 }]);
		expect(prisma.cliente.findFirst).not.toHaveBeenCalled();
	});

	it("en PV sin lista, la lista default del tenant resuelve precioVentaResuelto (LP-1.2)", async () => {
		const mockPV = { pvId: "pv-1", listaPrecioId: null };
		const mockProducts = [
			{
				id: "prod-1",
				nombre: "Producto 1",
				descripcion: null,
				precioCosto: 100,
				precioVenta: 150,
				stock: 10,
				fotos: [],
				categoriaId: "cat-1",
				unidadId: "und-1",
				vendorId: "v-1",
				createdAt: new Date(),
				updatedAt: new Date(),
				categoria: null,
				unidad: null,
				vendor: null,
			},
		];

		vi.mocked(prisma.puntoDeVenta.findFirst).mockResolvedValue(mockPV as any);
		vi.mocked(prisma.listaPrecio.findFirst).mockResolvedValue({ id: "lp-default" } as any);
		vi.mocked(prisma.producto.findMany).mockResolvedValue(mockProducts as any);
		vi.mocked(prisma.precioProducto.findMany).mockResolvedValue([
			{ productoId: "prod-1", listaPrecioId: "lp-default", precio: 120 },
		] as any);
		vi.mocked(prisma.stockUbicacion.findMany).mockResolvedValue([
			{
				productoId: "prod-1",
				cantidad: 12,
				cantidadReservada: 0,
				cantidadDisponible: 12,
			},
		] as any);

		const result = await getProductosPorUbicacion("pv-1");

		expect(result).toHaveLength(1);
		// La default aplica como fallback intermedio: base 150 → default 120.
		expect(result[0].precioVentaResuelto).toBe(120);
		expect(result[0].precioFuente).toBe("LISTA");
		expect(result[0].listaPrecioDefaultId).toBe("lp-default");
		// El array precios incluye las entradas de la default para que la UI
		// resuelva la misma cadena cliente > PV > default > base.
		expect(result[0].precios).toEqual([{ listaPrecioId: "lp-default", precio: 120 }]);
		// El lookup de la default va scoped al tenant y filtrado por esDefault.
		expect(prisma.listaPrecio.findFirst).toHaveBeenCalledWith(
			expect.objectContaining({
				where: expect.objectContaining({ tenantId: "tenant-1", esDefault: true }),
			}),
		);
	});

	it("con clienteId, precios trae las entradas de PV, cliente y default (LP-1.2)", async () => {
		const mockPV = { pvId: "pv-1", listaPrecioId: "lp-pv" };
		const mockProducts = [
			{
				id: "prod-1",
				nombre: "Producto 1",
				descripcion: null,
				precioCosto: 100,
				precioVenta: 150,
				stock: 10,
				fotos: [],
				categoriaId: "cat-1",
				unidadId: "und-1",
				vendorId: "v-1",
				createdAt: new Date(),
				updatedAt: new Date(),
				categoria: null,
				unidad: null,
				vendor: null,
			},
		];

		vi.mocked(prisma.puntoDeVenta.findFirst).mockResolvedValue(mockPV as any);
		vi.mocked(prisma.listaPrecio.findFirst).mockResolvedValue({ id: "lp-default" } as any);
		vi.mocked(prisma.cliente.findFirst).mockResolvedValue({
			clienteId: "cli-1",
			listaPrecioId: "lp-cli",
		} as any);
		vi.mocked(prisma.producto.findMany).mockResolvedValue(mockProducts as any);
		vi.mocked(prisma.precioProducto.findMany).mockResolvedValue([
			{ productoId: "prod-1", listaPrecioId: "lp-pv", precio: 160 },
			{ productoId: "prod-1", listaPrecioId: "lp-cli", precio: 140 },
			{ productoId: "prod-1", listaPrecioId: "lp-default", precio: 155 },
		] as any);
		vi.mocked(prisma.stockUbicacion.findMany).mockResolvedValue([
			{
				productoId: "prod-1",
				cantidad: 12,
				cantidadReservada: 0,
				cantidadDisponible: 12,
			},
		] as any);

		const result = await getProductosPorUbicacion("pv-1", "cli-1");

		expect(result).toHaveLength(1);
		// precioVentaResuelto sigue saliendo de la lista del PV (gana sobre la default).
		expect(result[0].precioVentaResuelto).toBe(160);
		expect(result[0].listaPrecioDefaultId).toBe("lp-default");
		expect(result[0].precios).toEqual(
			expect.arrayContaining([
				{ listaPrecioId: "lp-pv", precio: 160 },
				{ listaPrecioId: "lp-cli", precio: 140 },
				{ listaPrecioId: "lp-default", precio: 155 },
			]),
		);
	});

	it("en almacén no aplica la lista default (sin contexto de venta)", async () => {
		const mockAlmacen = { almacenId: "alm-1", nombre: "Almacen 1" };
		const mockProducts = [
			{
				id: "prod-1",
				nombre: "Producto 1",
				descripcion: null,
				precioCosto: 100,
				precioVenta: 150,
				stock: 50,
				fotos: [],
				categoriaId: "cat-1",
				unidadId: "und-1",
				vendorId: "v-1",
				createdAt: new Date(),
				updatedAt: new Date(),
				categoria: null,
				unidad: null,
				vendor: null,
			},
		];

		vi.mocked(prisma.puntoDeVenta.findFirst).mockResolvedValue(null);
		vi.mocked(prisma.almacen.findFirst).mockResolvedValue(mockAlmacen as any);
		vi.mocked(prisma.listaPrecio.findFirst).mockResolvedValue({ id: "lp-default" } as any);
		vi.mocked(prisma.producto.findMany).mockResolvedValue(mockProducts as any);
		vi.mocked(prisma.stockUbicacion.findMany).mockResolvedValue([
			{
				productoId: "prod-1",
				cantidad: 55,
				cantidadReservada: 0,
				cantidadDisponible: 55,
			},
		] as any);

		const result = await getProductosPorUbicacion("alm-1");

		expect(result).toHaveLength(1);
		// Sin contexto de punto de venta la default no participa: precio base.
		expect(result[0].precioVentaResuelto).toBe(150);
		expect(result[0].precios).toEqual([]);
		expect(prisma.listaPrecio.findFirst).not.toHaveBeenCalled();
	});

	it("en almacén no incluye precios ni consulta cliente aunque llegue clienteId", async () => {
		const mockAlmacen = { almacenId: "alm-1", nombre: "Almacen 1" };
		const mockProducts = [
			{
				id: "prod-1",
				nombre: "Producto 1",
				descripcion: null,
				precioCosto: 100,
				precioVenta: 150,
				stock: 50,
				fotos: [],
				categoriaId: "cat-1",
				unidadId: "und-1",
				vendorId: "v-1",
				createdAt: new Date(),
				updatedAt: new Date(),
				categoria: null,
				unidad: null,
				vendor: null,
			},
		];

		vi.mocked(prisma.puntoDeVenta.findFirst).mockResolvedValue(null);
		vi.mocked(prisma.almacen.findFirst).mockResolvedValue(mockAlmacen as any);
		vi.mocked(prisma.producto.findMany).mockResolvedValue(mockProducts as any);
		vi.mocked(prisma.stockUbicacion.findMany).mockResolvedValue([
			{
				productoId: "prod-1",
				cantidad: 55,
				cantidadReservada: 0,
				cantidadDisponible: 55,
			},
		] as any);

		const result = await getProductosPorUbicacion("alm-1", "cli-1");

		expect(result).toHaveLength(1);
		expect(result[0].precios).toEqual([]);
		expect(prisma.precioProducto.findMany).not.toHaveBeenCalled();
		expect(prisma.cliente.findFirst).not.toHaveBeenCalled();
	});

	it("rechaza con 403 si el contexto no trae tenantId (fail-closed)", async () => {
		vi.mocked(getAuthenticatedContext).mockResolvedValue({ userId: "user-1" });

		await expect(getProductosPorUbicacion("pv-1")).rejects.toMatchObject({
			status: 403,
		});
		expect(prisma.puntoDeVenta.findFirst).not.toHaveBeenCalled();
	});

	it("un cliente de otro tenant no filtra su lista al payload", async () => {
		const mockPV = { pvId: "pv-1", listaPrecioId: "lp-pv" };
		vi.mocked(prisma.puntoDeVenta.findFirst).mockResolvedValue(mockPV as any);
		// El lookup scoped no encuentra al cliente de otro tenant
		vi.mocked(prisma.cliente.findFirst).mockResolvedValue(null);
		vi.mocked(prisma.producto.findMany).mockResolvedValue([
			{
				id: "prod-1",
				nombre: "Producto 1",
				descripcion: null,
				precioCosto: 100,
				precioVenta: 150,
				stock: 10,
				fotos: [],
				categoriaId: "cat-1",
				unidadId: "und-1",
				vendorId: "v-1",
				createdAt: new Date(),
				updatedAt: new Date(),
				categoria: null,
				unidad: null,
				vendor: null,
			},
		] as any);
		vi.mocked(prisma.precioProducto.findMany).mockResolvedValue([
			{ productoId: "prod-1", listaPrecioId: "lp-pv", precio: 160 },
		] as any);
		vi.mocked(prisma.stockUbicacion.findMany).mockResolvedValue([
			{
				productoId: "prod-1",
				cantidad: 12,
				cantidadReservada: 0,
				cantidadDisponible: 12,
			},
		] as any);

		const result = await getProductosPorUbicacion("pv-1", "cli-ajeno");

		expect(prisma.cliente.findFirst).toHaveBeenCalledWith(
			expect.objectContaining({
				where: expect.objectContaining({ clienteId: "cli-ajeno", tenantId: "tenant-1" }),
			}),
		);
		expect(result[0].precios).toEqual([{ listaPrecioId: "lp-pv", precio: 160 }]);
	});
});
