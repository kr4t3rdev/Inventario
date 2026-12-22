/**
 * @description Server Actions para mermas.
 *
 * @module features/mermas/actions
 */
"use server";

import { Prisma } from '@/generated/prisma/client';
import { revalidatePath } from "next/cache";
import { withAction, ActionError } from "@/lib/server-actions";
import { prisma } from "@/lib/prisma";
import { requireTenant, requirePermission } from "@/lib/services/tenant-scope";
import { notificarMerma } from "@/lib/notificaciones-utils";
import {
	mapearMotivoLegacy,
} from "@/features/inventario/movimientos";
import { reclamarMerma, revertirStockMerma, debitarMermaTrazada } from "./services/movimientos-merma";
import { filtroMermaLectura } from "./services/filtro-mermas";
import { registrarMermaEnTransaccion, leerFisicoMerma } from "./services/registrar-merma-service";
import {
	emitirReconocimientoMerma,
	revertirMermaContableEnTransaccion,
} from "@/features/contabilidad-formal/services/inventory-adjustment-posting-service";
import { createMermaSchema, updateMermaSchema } from "./schemas";
import type { CreateMermaInput, UpdateMermaInput } from "./schemas";
import type { AuthenticatedUser } from "@/lib/auth-middleware";

const MERMA_INCLUDE = {
  producto: true,
  creadoPor: { select: { userId: true, name: true } },
} as const;

export const getMermasAction = withAction(
	async (_input: void, user: AuthenticatedUser) => {
		const tenantId = requireTenant(user);
		requirePermission(user, "inventario.mermas.registrar", "registrar mermas");
		return prisma.merma.findMany({
			where: filtroMermaLectura(tenantId),
			include: MERMA_INCLUDE,
			orderBy: { createdAt: "desc" },
		});
	},
);

export const getMermaByIdAction = withAction(
	async (id: string, user: AuthenticatedUser) => {
		const tenantId = requireTenant(user);
		requirePermission(user, "inventario.mermas.registrar", "registrar mermas");
		const merma = await prisma.merma.findFirst({
			where: { mermaId: id, ...filtroMermaLectura(tenantId) },
			include: MERMA_INCLUDE,
		});
		if (!merma) throw new ActionError("Merma no encontrada", "NOT_FOUND");
		return merma;
	},
);

export const createMermaAction = withAction(
	async (input: CreateMermaInput, user: AuthenticatedUser) => {
		const parsed = createMermaSchema.parse(input);
		const tenantId = requireTenant(user);
		requirePermission(user, "inventario.mermas.registrar", "registrar mermas");

		const producto = await prisma.producto.findUnique({
			where: { id: parsed.productoId },
			select: {
				id: true,
				stock: true,
				precioCosto: true,
				tenantId: true,
				almacenId: true,
			},
		});
		if (!producto) throw new ActionError("Producto no encontrado", "NOT_FOUND");
		if (producto.tenantId !== tenantId)
			throw new ActionError("Producto no encontrado", "NOT_FOUND");

		const almacenIdEfectivo = parsed.almacenId ?? producto.almacenId;
		if (!almacenIdEfectivo)
			throw new ActionError("El producto no tiene almacén asignado", "VALIDATION_ERROR");
		const almacen = await prisma.almacen.findFirst({
			where: { almacenId: almacenIdEfectivo, tenantId },
			select: { almacenId: true },
		});
		if (!almacen) throw new ActionError("Almacén no encontrado", "NOT_FOUND");
		const stockUbicacion = await prisma.stockUbicacion.findUnique({
			where: {
				productoId_tipoUbicacion_ubicacionId: {
					productoId: parsed.productoId,
					tipoUbicacion: "almacen",
					ubicacionId: almacenIdEfectivo,
				},
			},
			select: { cantidadDisponible: true },
		});
		if (!stockUbicacion || stockUbicacion.cantidadDisponible < parsed.cantidad) {
			throw new ActionError(
				`Stock insuficiente en el almacén. Disponible: ${stockUbicacion?.cantidadDisponible ?? 0}`,
				"STOCK_INSUFICIENTE",
			);
		}

		// Crear merma y actualizar stock en transacción (núcleo compartido
		// con la API móvil: kardex, espejo y autoría en un solo punto).
		const merma = await prisma.$transaction(async (tx: any) =>
			registrarMermaEnTransaccion(tx, {
				tenantId,
				productoId: parsed.productoId,
				cantidad: parsed.cantidad,
				motivo: parsed.motivo ?? null,
				almacenId: almacenIdEfectivo,
				creadoPorId: user.userId,
				costoUnitario: producto.precioCosto,
			}, { include: MERMA_INCLUDE }),
		);

		try {
			await notificarMerma(merma.mermaId);
		} catch (error) {
			console.error("Error enviando notificación de merma:", error);
		}

		revalidatePath("/busy/mermas");
		return merma;
	},
);

export const updateMermaAction = withAction(
	async (input: UpdateMermaInput, user: AuthenticatedUser) => {
		const parsed = updateMermaSchema.parse(input);
		const { mermaId, ...data } = parsed;
		const tenantId = requireTenant(user);
		requirePermission(user, "inventario.mermas.editar", "editar mermas");

		const mermaActual = await prisma.merma.findFirst({
			where: { mermaId, ...filtroMermaLectura(tenantId) },
			select: {
				mermaId: true,
				productoId: true,
				cantidad: true,
				tenantId: true,
				almacenId: true,
				updatedAt: true,
				costoTotal: true,
			},
		});
		if (!mermaActual) throw new ActionError("Merma no encontrada", "NOT_FOUND");

		const productoId = data.productoId ?? mermaActual.productoId;
		const cantidad = data.cantidad ?? mermaActual.cantidad;
		const nuevoAlmacenId = data.almacenId ?? mermaActual.almacenId;
		const oldAlmacenId = mermaActual.almacenId as string;

		const productoCambia = productoId !== mermaActual.productoId;
		const cantidadCambia = cantidad !== mermaActual.cantidad;
		const almacenCambia = data.almacenId !== undefined && nuevoAlmacenId !== oldAlmacenId;

		if (productoCambia || cantidadCambia || almacenCambia) {
			if (!mermaActual.almacenId) throw new ActionError("Merma sin almacén verificable", "STOCK_DETALLE_INCONSISTENTE");
			// Resolver almacén destino: si cambia producto, puede venir del producto nuevo
			let resolvedAlmacenId = nuevoAlmacenId as string;
			// Precio de costo vigente al momento de la edición para recalcular el costo.
			let precioCostoVigente: number | null = null;
			if (productoCambia) {
				const productoNuevo = await prisma.producto.findFirst({
					where: { id: productoId, tenantId },
					select: { id: true, almacenId: true, precioCosto: true },
				});
				if (!productoNuevo)
					throw new ActionError("Producto no encontrado", "NOT_FOUND");
				if (data.almacenId === undefined) {
					resolvedAlmacenId = productoNuevo.almacenId;
				}
				precioCostoVigente = productoNuevo.precioCosto;
			} else if (cantidadCambia) {
				const productoActual = await prisma.producto.findFirst({
					where: { id: productoId, tenantId },
					select: { precioCosto: true },
				});
				if (!productoActual)
					throw new ActionError("Producto no encontrado", "NOT_FOUND");
				precioCostoVigente = productoActual.precioCosto;
			}
			if (!resolvedAlmacenId) {
				throw new ActionError("El producto no tiene almacén asignado", "VALIDATION_ERROR");
			}
			const almacen = await prisma.almacen.findFirst({
				where: { almacenId: resolvedAlmacenId, tenantId },
				select: { almacenId: true },
			});
			if (!almacen) throw new ActionError("Almacén no encontrado", "NOT_FOUND");

			const cantidadAdicional =
				productoCambia || almacenCambia
					? cantidad
					: cantidad - mermaActual.cantidad;

			if (cantidadAdicional > 0) {
				const stockNuevo = await prisma.stockUbicacion.findUnique({
					where: {
						productoId_tipoUbicacion_ubicacionId: {
							productoId,
							tipoUbicacion: "almacen",
							ubicacionId: resolvedAlmacenId,
						},
					},
					select: { cantidadDisponible: true },
				});
				if (!stockNuevo || stockNuevo.cantidadDisponible < cantidadAdicional) {
					throw new ActionError("Stock insuficiente", "STOCK_INSUFICIENTE");
				}
			}

			const merma = await prisma.$transaction(async (tx: any) => {
			const updatedAt = await reclamarMerma(tx, mermaActual);
			await revertirMermaContableEnTransaccion(tx, {
				tenantId,
				userId: user.userId,
			}, mermaId);
			const updated = await tx.merma.update({
				where: { mermaId },
				data: {
					productoId,
					cantidad,
					updatedAt,
					motivo: data.motivo ?? undefined,
					almacenId: resolvedAlmacenId,
					...(precioCostoVigente !== null && {
						costoTotal: new Prisma.Decimal(precioCostoVigente).times(cantidad).toNumber(),
					}),
				},
				include: MERMA_INCLUDE,
			});

			const movimientosOriginales = await revertirStockMerma(tx, { ...mermaActual, tenantId, creadoPorId: user.userId });

			// Kardex de la merma editada: costo vigente si se recalculó,
			// si no, el costo histórico del movimiento original.
			const ultimo = movimientosOriginales.reduce<{ indice: number; costo?: number }>((actual, m) => {
				const match = /^SALIDA-(\d+)(?:-HOJA-\d+)?$/.exec(m.secuencia);
				const indice = match ? Number(match[1]) : -1;
				return indice > actual.indice ? { indice, costo: m.costoUnitario } : actual;
			}, { indice: -1 });
			const costoDocumento = mermaActual.costoTotal !== null && Number(mermaActual.costoTotal) >= 0 && mermaActual.cantidad > 0 &&
				new Prisma.Decimal(mermaActual.costoTotal).div(mermaActual.cantidad).decimalPlaces() <= 4
				? new Prisma.Decimal(mermaActual.costoTotal).div(mermaActual.cantidad).toNumber() : undefined;
			const costoUnitarioNuevo = precioCostoVigente ?? ultimo.costo ?? costoDocumento;
			if (costoUnitarioNuevo === undefined || costoUnitarioNuevo === null)
				throw new ActionError("Costo histórico de la merma no verificable", "STOCK_DETALLE_INCONSISTENTE");
			await debitarMermaTrazada(tx, { tenantId, productoId, almacenId: resolvedAlmacenId, cantidad,
				mermaId, creadoPorId: user.userId, costoUnitario: costoUnitarioNuevo, indice: ultimo.indice + 1 });

			// Espejo: los ajustes previos de la merma quedan anulados y se
			// registra la nueva versión con los valores editados.
			await tx.ajusteInventario.updateMany({
				where: { tenantId, origenMermaId: mermaId },
				data: { estado: "ANULADO" },
			});

			const fisicoPosterior = await leerFisicoMerma(tx, tenantId, productoId, resolvedAlmacenId);

			const ajusteNuevo = await tx.ajusteInventario.create({
				data: {
					tenantId,
					productoId,
					tipoUbicacion: "almacen",
					ubicacionId: resolvedAlmacenId,
					motivo: mapearMotivoLegacy(data.motivo),
					cantidadTeorica: fisicoPosterior + cantidad,
					cantidadContada: fisicoPosterior,
					diferencia: -cantidad,
					costoUnitario: costoUnitarioNuevo ?? 0,
					costoTotal: new Prisma.Decimal(costoUnitarioNuevo ?? 0).times(-cantidad).toNumber(),
					estado: "APLICADO",
					origenMermaId: mermaId,
					creadoPorId: user.userId,
				},
			});
			if (typeof ajusteNuevo?.id !== "string") {
				throw new Error("El ajuste de merma no devolvió su identificador");
			}
			await emitirReconocimientoMerma(tx, {
				tenantId,
				userId: user.userId,
			}, {
				ajusteInventarioId: ajusteNuevo.id,
				fecha: ajusteNuevo.createdAt instanceof Date ? ajusteNuevo.createdAt : new Date(),
				costoTotal: new Prisma.Decimal(costoUnitarioNuevo ?? 0).times(-cantidad).toNumber(),
			});

			return updated;
		});

			revalidatePath("/busy/mermas");
			return merma;
		}

		// Solo cambió el motivo — no tocar stock
		const merma = await prisma.merma.update({
			where: { mermaId, ...filtroMermaLectura(tenantId), updatedAt: mermaActual.updatedAt, productoId: mermaActual.productoId, cantidad: mermaActual.cantidad, almacenId: mermaActual.almacenId },
			data: { motivo: data.motivo ?? undefined },
			include: MERMA_INCLUDE,
		});

		revalidatePath("/busy/mermas");
		return merma;
	},
);

export const deleteMermaAction = withAction(
	async (id: string, user: AuthenticatedUser) => {
		const tenantId = requireTenant(user);
		requirePermission(user, "inventario.mermas.eliminar", "eliminar mermas");
		const merma = await prisma.merma.findFirst({
			where: { mermaId: id, ...filtroMermaLectura(tenantId) },
			select: {
				mermaId: true,
				productoId: true,
				cantidad: true,
				almacenId: true,
				tenantId: true,
				updatedAt: true,
			},
		});
		if (!merma) throw new ActionError("Merma no encontrada", "NOT_FOUND");

		await prisma.$transaction(async (tx: any) => {
			await reclamarMerma(tx, merma);
			await revertirMermaContableEnTransaccion(tx, {
				tenantId,
				userId: user.userId,
			}, merma.mermaId);
			await revertirStockMerma(tx, { ...merma, tenantId, creadoPorId: user.userId });
			await tx.ajusteInventario.updateMany({
				where: { tenantId, origenMermaId: merma.mermaId },
				data: { estado: "ANULADO" },
			});
			await tx.merma.delete({ where: { mermaId: id } });
		});

		revalidatePath("/busy/mermas");
		return { id, eliminado: true };
	},
);

export const getMermaStatsAction = withAction(
	async (_input: void, user: AuthenticatedUser) => {
		const tenantId = requireTenant(user);
		requirePermission(user, "inventario.mermas.registrar", "registrar mermas");
		const totalMermas = await prisma.merma.count({ where: filtroMermaLectura(tenantId) });

		const fechaInicio = new Date();
		fechaInicio.setMonth(fechaInicio.getMonth() - 6);

		const mermasPorMes = await prisma.$queryRaw<{ mes: Date; total: number }[]>`
    SELECT 
      DATE_TRUNC('month', m."createdAt") as mes,
      SUM(m.cantidad) as total
    FROM "Merma" m
    JOIN "Producto" p ON p.id = m."productoId" AND p."tenantId" = m."tenantId"
    LEFT JOIN "Almacen" a ON a."almacenId" = m."almacenId" AND a."tenantId" = m."tenantId"
    WHERE m."tenantId" = ${tenantId} AND m."createdAt" >= ${fechaInicio}
      AND (m."almacenId" IS NULL OR a."almacenId" IS NOT NULL)
    GROUP BY DATE_TRUNC('month', m."createdAt")
    ORDER BY mes ASC
  `;

		return {
			totalMermas,
			mermasPorMes: mermasPorMes.map((item) => ({
				mes: new Date(item.mes).toISOString().slice(0, 7),
				total: Number(item.total),
			})),
		};
	},
);
