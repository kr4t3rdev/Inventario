/**
 * @description Server Actions para transferencias.
 *
 * @module features/transferencias/actions
 */
"use server";

import { revalidatePath } from "next/cache";
import { withAction, ActionError } from "@/lib/server-actions";
import { prisma } from "@/lib/prisma";
import { requirePermission, requireTenant } from "@/lib/services/tenant-scope";
import { notificarTransferencia } from "@/lib/notificaciones-utils";
import { upsertStockUbicacion } from "@/lib/services/stock-ubicacion-service";
import {
	getMovimientosDeOrigen,
	registrarMovimiento,
	revertirMovimientosDeOrigen,
} from "@/features/inventario/movimientos";
import {
	createTransferenciaSchema,
	updateTransferenciaSchema,
	aprobarTransferenciaSchema,
	completarTransferenciaSchema,
	rechazarTransferenciaSchema,
} from "./schemas";
import type {
	CreateTransferenciaInput,
	UpdateTransferenciaInput,
	AprobarTransferenciaInput,
	CompletarTransferenciaInput,
	RechazarTransferenciaInput,
} from "./schemas";
import { calcularAporteRecibido, calcularUnidadesMovidas } from "./lib/stock-pv";
import { siguienteIndiceKardex } from "./lib/kardex-secuencia";
import type { AuthenticatedUser } from "@/lib/auth-middleware";

// ─── Helpers ───────────────────────────────────────────────

async function getStockDisponibleEnPuntoVenta(
	productoId: string,
	puntoDeVentaId: string,
): Promise<number> {
	// BUG-3: las transferencias canceladas/rechazadas o eliminadas lógicamente
	// no mueven stock; incluirlas distorsionaba el disponible del PV.
	// Con la recepción PARCIAL de la Sesión B el stock solo se mueve al
	// recibir, así que el aporte real de cada fila es lo recibido
	// (cantidadRecibida), no lo enviado (cantidad); las filas sin recepción
	// (PENDIENTE, APROBADA, EN_TRANSITO) aún no movieron nada.
	const [entradas, salidas, ventasItems, ventasLegacy] = await Promise.all([
		prisma.transferencia.findMany({
			where: {
				productoId,
				puntoDeVentaDestinoId: puntoDeVentaId,
				deletedAt: null,
				estado: { notIn: ["CANCELADA", "RECHAZADA"] },
			},
			select: { estado: true, cantidad: true, cantidadRecibida: true },
		}),
		prisma.transferencia.findMany({
			where: {
				productoId,
				puntoDeVentaOrigenId: puntoDeVentaId,
				deletedAt: null,
				estado: { notIn: ["CANCELADA", "RECHAZADA"] },
			},
			select: { estado: true, cantidad: true, cantidadRecibida: true },
		}),
		prisma.ventaItem.aggregate({
			where: {
				productoId,
				// Complemento del BUG-3: una venta anulada ya no consume stock.
				venta: { puntoDeVentaId, deletedAt: null, estado: { not: "ANULADA" } },
			},
			_sum: { cantidad: true },
		}),
		prisma.venta.aggregate({
			where: {
				productoId,
				puntoDeVentaId,
				deletedAt: null,
				estado: { not: "ANULADA" },
				items: { none: {} },
			},
			_sum: { cantidad: true },
		}),
	]);
	const ventasTotal =
		(ventasItems._sum.cantidad || 0) + (ventasLegacy._sum.cantidad || 0);
	return (
		calcularAporteRecibido(entradas) -
		calcularAporteRecibido(salidas) -
		ventasTotal
	);
}

// B-01: el correlativo es por tenant (la unicidad es (tenantId, numeroTransferencia)).
async function generarNumeroTransferencia(tx: any, tenantId: string): Promise<string> {
	const year = new Date().getFullYear();
	const count = await tx.transferencia.count({
		where: {
			tenantId,
			createdAt: {
				gte: new Date(`${year}-01-01`),
				lt: new Date(`${year + 1}-01-01`),
			},
		},
	});
	return `TRF-${year}-${String(count + 1).padStart(6, "0")}`;
}

function computeTipoYNombre(t: any) {
	let tipo = "",
		origenNombre = "",
		destinoNombre = "";
	if (t.origen) {
		origenNombre = `${t.origen.nombre} (Almacén)`;
		tipo += "Almacén";
	} else if (t.puntoDeVentaOrigen) {
		origenNombre = `${t.puntoDeVentaOrigen.nombre} (Punto de Venta)`;
		tipo += "Punto de Venta";
	}
	tipo += " → ";
	if (t.destino) {
		destinoNombre = `${t.destino.nombre} (Almacén)`;
		tipo += "Almacén";
	} else if (t.puntoDeVentaDestino) {
		destinoNombre = `${t.puntoDeVentaDestino.nombre} (Punto de Venta)`;
		tipo += "Punto de Venta";
	}
	return { tipoTransferencia: tipo, origenNombre, destinoNombre };
}

const TRANSFERENCIA_LIST_SELECT = {
	transferenciaId: true,
	numeroTransferencia: true,
	productoId: true,
	cantidad: true,
	cantidadRecibida: true,
	costoUnitario: true,
	costoTotal: true,
	estado: true,
	createdAt: true,
	updatedAt: true,
	producto: { select: { nombre: true, codigoInterno: true } },
	origen: { select: { almacenId: true, nombre: true } },
	destino: { select: { almacenId: true, nombre: true } },
	puntoDeVentaOrigen: { select: { pvId: true, nombre: true } },
	puntoDeVentaDestino: { select: { pvId: true, nombre: true } },
	creadoPor: { select: { userId: true, name: true, email: true } },
} as const;

const TRANSFERENCIA_DETAIL_INCLUDE = {
	producto: true,
	origen: true,
	destino: true,
	puntoDeVentaOrigen: true,
	puntoDeVentaDestino: true,
	creadoPor: { select: { userId: true, name: true, email: true } },
} as const;

// ─── Server Actions ───────────────────────────────────────

export const getTransferenciasAction = withAction(
	async (
		input: { page?: number; limit?: number } = {},
		user: AuthenticatedUser,
	) => {
		const tenantId = requireTenant(user);
		const page = input.page || 1;
		const limit = input.limit || 10;
		const skip = (page - 1) * limit;

		const transferencias = await prisma.transferencia.findMany({
			where: { tenantId, deletedAt: null },
			select: TRANSFERENCIA_LIST_SELECT,
			skip,
			take: limit,
			orderBy: { createdAt: "desc" },
		});

		const total = await prisma.transferencia.count({
			where: { tenantId, deletedAt: null },
		});

		const transferenciasProcessed = transferencias.map((t: any) => {
			const { tipoTransferencia, origenNombre, destinoNombre } =
				computeTipoYNombre(t);
			return {
				transferenciaId: t.transferenciaId,
				numeroTransferencia: t.numeroTransferencia,
				productoId: t.productoId,
				productoNombre: t.producto.nombre,
				productoCodigoInterno: t.producto.codigoInterno,
				cantidad: t.cantidad,
				cantidadRecibida: t.cantidadRecibida,
				costoUnitario: t.costoUnitario,
				costoTotal: t.costoTotal,
				tipoTransferencia,
				origenNombre,
				destinoNombre,
				estado: t.estado,
				creadoPor: t.creadoPor,
				createdAt: t.createdAt,
				updatedAt: t.updatedAt,
			};
		});

		return {
			transferencias: transferenciasProcessed,
			pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
		};
	},
);

export const getTransferenciaByIdAction = withAction(
	async (id: string, user: AuthenticatedUser) => {
		const tenantId = requireTenant(user);
		const t = await prisma.transferencia.findFirst({
			where: { transferenciaId: id, tenantId, deletedAt: null },
			include: TRANSFERENCIA_DETAIL_INCLUDE,
		});
		if (!t) throw new ActionError("Transferencia no encontrada", "NOT_FOUND");
		return t;
	},
);

export const createTransferenciaAction = withAction(
	async (input: CreateTransferenciaInput, user: AuthenticatedUser) => {
		const parsed = createTransferenciaSchema.parse(input);
		const tenantId = requireTenant(user);
		requirePermission(user, "inventario.transferencias.gestionar", "crear transferencias");
		const {
			productos,
			tipoOrigen,
			origenId,
			tipoDestino,
			destinoId,
			descripcion,
		} = parsed;

		if (tipoOrigen === tipoDestino && origenId === destinoId) {
			throw new ActionError(
				"El origen y destino no pueden ser iguales",
				"VALIDATION_ERROR",
			);
		}

		// Validar productos
		const productosValidados: any[] = [];
		for (const item of productos) {
			const producto = await prisma.producto.findUnique({
				where: { id: item.productoId },
				select: {
					id: true,
					nombre: true,
					stock: true,
					precioCosto: true,
					tenantId: true,
				},
			});
			if (!producto || producto.tenantId !== tenantId) {
				throw new ActionError(
					`Producto con ID ${item.productoId} no encontrado`,
					"NOT_FOUND",
				);
			}

			if (tipoOrigen === "punto_venta") {
				const stockDisponible = await getStockDisponibleEnPuntoVenta(
					item.productoId,
					origenId,
				);
				if (stockDisponible < item.cantidad)
					throw new ActionError(
						`Stock insuficiente para ${producto.nombre} en el punto de venta`,
						"STOCK_INSUFICIENTE",
					);
			} else {
				const stockAlmacen = await prisma.stockUbicacion.findUnique({
					where: {
						productoId_tipoUbicacion_ubicacionId: {
							productoId: item.productoId,
							tipoUbicacion: "almacen",
							ubicacionId: origenId,
						},
					},
					select: { cantidadDisponible: true },
				});
				if (!stockAlmacen) {
					throw new ActionError(
						`El producto ${producto.nombre} no tiene registro de stock en el almacén origen`,
						"STOCK_INCONSISTENTE",
					);
				}
				if (stockAlmacen.cantidadDisponible < item.cantidad) {
					throw new ActionError(
						`Stock insuficiente para ${producto.nombre}. Disponible: ${stockAlmacen.cantidadDisponible}`,
						"STOCK_INSUFICIENTE",
					);
				}
			}
			productosValidados.push({ producto, cantidad: item.cantidad });
		}

		// Validar origen/destino (siempre con aislamiento por tenant)
		const origenValido =
			tipoOrigen === "almacen"
				? await prisma.almacen.findFirst({
						where: { almacenId: origenId, tenantId },
					})
				: await prisma.puntoDeVenta.findFirst({
						where: { pvId: origenId, tenantId },
					});
		if (!origenValido) {
			throw new ActionError("Origen no encontrado", "NOT_FOUND");
		}

		const destinoValido =
			tipoDestino === "almacen"
				? await prisma.almacen.findFirst({
						where: { almacenId: destinoId, tenantId },
					})
				: await prisma.puntoDeVenta.findFirst({
						where: { pvId: destinoId, tenantId },
					});
		if (!destinoValido) {
			throw new ActionError("Destino no encontrado", "NOT_FOUND");
		}

		// Crear en transacción con reintento ante colisión de numeración (P2002)
		// sobre el correlativo por tenant.
		const MAX_INTENTOS = 3;
		let result: any[] | null = null;
		for (let intento = 0; intento < MAX_INTENTOS; intento++) {
			try {
				result = await prisma.$transaction(async (tx: any) => {
					const transferenciasCreadas = [];
					const numeroTransferencia = await generarNumeroTransferencia(tx, tenantId);

					for (const [
						idx,
						{ producto, cantidad },
					] of productosValidados.entries()) {
						const costoTotal = cantidad * producto.precioCosto;
						const data: any = {
							tenantId,
							productoId: producto.id,
							cantidad,
							costoUnitario: producto.precioCosto,
							costoTotal,
							descripcion: descripcion || `Transferencia - ${producto.nombre}`,
							estado: parsed.estado ?? "COMPLETADA",
							creadoPorId: user.userId,
							numeroTransferencia: `${numeroTransferencia}-${String(transferenciasCreadas.length + 1).padStart(3, "0")}`,
						};
						if (tipoOrigen === "almacen") data.origenId = origenId;
						else data.puntoDeVentaOrigenId = origenId;
						if (tipoDestino === "almacen") data.destinoId = destinoId;
						else data.puntoDeVentaDestinoId = destinoId;

						const transferencia = await tx.transferencia.create({ data });

						const estadoFinal = parsed.estado ?? "COMPLETADA";

						if (estadoFinal === "COMPLETADA") {
							await upsertStockUbicacion(tx, {
								productoId: producto.id,
								tipoUbicacion: tipoOrigen,
								ubicacionId: origenId,
								modo: "increment",
								delta: -cantidad,
							});
							await upsertStockUbicacion(tx, {
								productoId: producto.id,
								tipoUbicacion: tipoDestino,
								ubicacionId: destinoId,
								modo: "increment",
								delta: cantidad,
							});
							await registrarMovimiento(tx, {
								tenantId,
								productoId: producto.id,
								tipoOrigen: "TRANSFERENCIA",
								origenId: transferencia.transferenciaId,
								tipoUbicacion: tipoOrigen,
								ubicacionId: origenId,
								cantidad: -cantidad,
								costoUnitario: producto.precioCosto,
								secuencia: `SALIDA-${idx}`,
								creadoPorId: user.userId,
							});
							await registrarMovimiento(tx, {
								tenantId,
								productoId: producto.id,
								tipoOrigen: "TRANSFERENCIA",
								origenId: transferencia.transferenciaId,
								tipoUbicacion: tipoDestino,
								ubicacionId: destinoId,
								cantidad,
								costoUnitario: producto.precioCosto,
								secuencia: `ENTRADA-${idx}`,
								creadoPorId: user.userId,
							});
						}

						transferenciasCreadas.push(transferencia);
					}
					return transferenciasCreadas;
				});
				break;
			} catch (error: unknown) {
				const esColision =
					(typeof (error as { code?: string })?.code === "string" &&
						(error as { code?: string }).code === "P2002");
				if (!esColision || intento === MAX_INTENTOS - 1) throw error;
				console.warn("createTransferenciaAction: colisión de numeración de transferencia, reintentando");
			}
		}
		if (!result) {
			throw new ActionError("No fue posible generar la numeración de la transferencia", "INTERNAL");
		}

		for (const t of result) {
			try {
				await notificarTransferencia(t.transferenciaId);
			} catch (e) {
				console.error("createTransferenciaAction: falló la notificación de la transferencia", e);
			}
		}

		revalidatePath("/busy/transferencias");
		return {
			message: `${result.length} transferencias creadas`,
			transferencias: result,
			totalProductos: result.length,
		};
	},
);

export const updateTransferenciaAction = withAction(
	async (input: UpdateTransferenciaInput, user: AuthenticatedUser) => {
		const parsed = updateTransferenciaSchema.parse(input);
		const tenantId = requireTenant(user);
		requirePermission(user, "inventario.transferencias.gestionar", "editar transferencias");
		const {
			transferenciaId,
			productoId,
			cantidad,
			tipoOrigen,
			origenId,
			tipoDestino,
			destinoId,
		} = parsed;

		if (tipoOrigen === tipoDestino && origenId === destinoId) {
			throw new ActionError("El origen y destino no pueden ser iguales", "VALIDATION_ERROR");
		}

		const existing = await prisma.transferencia.findFirst({
			where: { transferenciaId, tenantId, deletedAt: null },
			select: {
				productoId: true,
				cantidad: true,
				cantidadRecibida: true,
				costoUnitario: true,
				origenId: true,
				destinoId: true,
				puntoDeVentaOrigenId: true,
				puntoDeVentaDestinoId: true,
				estado: true,
			},
		});
		if (!existing)
			throw new ActionError("Transferencia no encontrada", "NOT_FOUND");
		// B-2: con mercancía en camino o recepción iniciada, el documento ya no
		// admite edición (las cantidades recibidas quedarían incoherentes).
		if (["EN_TRANSITO", "PARCIAL"].includes(existing.estado!)) {
			throw new ActionError(
				"No se puede editar una transferencia en tránsito o con recepción parcial",
				"VALIDATION_ERROR",
			);
		}

		const oldProductoId = existing.productoId!;
		const oldTipoOrigen = existing.origenId ? "almacen" : "punto_venta";
		const oldOrigenId = existing.origenId ?? existing.puntoDeVentaOrigenId;
		const oldTipoDestino = existing.destinoId ? "almacen" : "punto_venta";
		const oldDestinoId = existing.destinoId ?? existing.puntoDeVentaDestinoId;

		const oldCantidad = existing.cantidad;
		const origenCambio =
			oldTipoOrigen !== tipoOrigen || oldOrigenId !== origenId;
		const destinoCambio =
			oldTipoDestino !== tipoDestino || oldDestinoId !== destinoId;
		const cantidadCambio = oldCantidad !== cantidad;
		const productoCambio = oldProductoId !== productoId;

		if (!origenCambio && !destinoCambio && !cantidadCambio && !productoCambio) {
			return { message: "Sin cambios", transferencia: existing as any };
		}

		// Las referencias nuevas deben pertenecer al mismo tenant antes de
		// modificar el documento o compensar sus movimientos.
		if (productoCambio) {
			const producto = await prisma.producto.findUnique({ where: { id: productoId }, select: { tenantId: true } });
			if (producto?.tenantId !== tenantId) throw new ActionError("Producto no encontrado", "NOT_FOUND");
		}
		for (const [cambio, tipo, id] of [[origenCambio, tipoOrigen, origenId], [destinoCambio, tipoDestino, destinoId]] as const) {
			if (!cambio) continue;
			const ubicacion = tipo === "almacen"
				? await prisma.almacen.findFirst({ where: { almacenId: id, tenantId } })
				: await prisma.puntoDeVenta.findFirst({ where: { pvId: id, tenantId } });
			if (!ubicacion) throw new ActionError("Ubicación no encontrada", "NOT_FOUND");
		}

		const result = await prisma.$transaction(async (tx: any) => {
			const updateData: Record<string, unknown> = {
				productoId,
				cantidad,
			};

			// La recepción explícita debe seguir la cantidad que se vuelve a mover.
			// Las creaciones directas legacy conservan null y su fallback al total.
			if (existing.estado === "COMPLETADA" && existing.cantidadRecibida != null) {
				updateData.cantidadRecibida = cantidad;
			}

			if (tipoOrigen === "almacen") {
				updateData.origenId = origenId;
				updateData.puntoDeVentaOrigenId = null;
			} else {
				updateData.origenId = null;
				updateData.puntoDeVentaOrigenId = origenId;
			}

			if (tipoDestino === "almacen") {
				updateData.destinoId = destinoId;
				updateData.puntoDeVentaDestinoId = null;
			} else {
				updateData.destinoId = null;
				updateData.puntoDeVentaDestinoId = destinoId;
			}

			const claim = await tx.transferencia.updateMany({
				where: { transferenciaId, tenantId, deletedAt: null, ...existing },
				data: updateData,
			});
			if (claim.count !== 1)
				throw new ActionError("La transferencia cambió; vuelve a cargarla e inténtalo de nuevo", "CONFLICT");

			// Solo resincronizar stock si la transferencia estaba COMPLETADA
			if (existing.estado === "COMPLETADA") {
				const syncOrigen = origenCambio || cantidadCambio || productoCambio;
				const syncDestino = destinoCambio || cantidadCambio || productoCambio;

				// ── Revertir movimiento anterior (oldProductoId) ──
				if (syncOrigen) {
					await upsertStockUbicacion(tx, {
						productoId: oldProductoId,
						tipoUbicacion: oldTipoOrigen as "almacen" | "punto_venta",
						ubicacionId: oldOrigenId!,
						modo: "increment",
						delta: oldCantidad,
					});
				}
				if (syncDestino) {
					await upsertStockUbicacion(tx, {
						productoId: oldProductoId,
						tipoUbicacion: oldTipoDestino as "almacen" | "punto_venta",
						ubicacionId: oldDestinoId!,
						modo: "increment",
						delta: -oldCantidad,
					});
				}

				// ── Aplicar movimiento nuevo (new productoId) ──
				if (syncOrigen) {
					await upsertStockUbicacion(tx, {
						productoId,
						tipoUbicacion: tipoOrigen as "almacen" | "punto_venta",
						ubicacionId: origenId,
						modo: "increment",
						delta: -cantidad,
					});
				}
				if (syncDestino) {
					await upsertStockUbicacion(tx, {
						productoId,
						tipoUbicacion: tipoDestino as "almacen" | "punto_venta",
						ubicacionId: destinoId,
						modo: "increment",
						delta: cantidad,
					});
				}

				// Kardex: compensar el documento original y registrar la nueva versión.
				const originales = await getMovimientosDeOrigen(tx, {
					tenantId,
					tipoOrigen: "TRANSFERENCIA",
					origenId: transferenciaId,
				});
				const costoKardex =
					originales.find((m) => m.secuencia.startsWith("SALIDA"))
						?.costoUnitario ?? existing.costoUnitario ?? 0;

				await revertirMovimientosDeOrigen(tx, {
					tenantId,
					tipoOrigen: "TRANSFERENCIA",
					origenId: transferenciaId,
					creadoPorId: user.userId,
				});

				// Costo cero también es una capa válida: omitir su kardex ocultaría
				// unidades movidas y volvería imposible reconstruir el corte.
				const indice = siguienteIndiceKardex(
					originales.map((m) => m.secuencia),
				);
				await registrarMovimiento(tx, {
					tenantId,
					productoId,
					tipoOrigen: "TRANSFERENCIA",
					origenId: transferenciaId,
					tipoUbicacion: tipoOrigen,
					ubicacionId: origenId,
					cantidad: -cantidad,
					costoUnitario: costoKardex,
					secuencia: `SALIDA-${indice}`,
					creadoPorId: user.userId,
				});
				await registrarMovimiento(tx, {
					tenantId,
					productoId,
					tipoOrigen: "TRANSFERENCIA",
					origenId: transferenciaId,
					tipoUbicacion: tipoDestino,
					ubicacionId: destinoId,
					cantidad,
					costoUnitario: costoKardex,
					secuencia: `ENTRADA-${indice}`,
					creadoPorId: user.userId,
				});
			}

			const updated = await tx.transferencia.findUnique({
				where: { transferenciaId },
			});
			return updated;
		});

		revalidatePath("/busy/transferencias");
		return { message: "Transferencia actualizada", transferencia: result };
	},
);

export const deleteTransferenciaAction = withAction(
	async (id: string, user: AuthenticatedUser) => {
		const tenantId = requireTenant(user);
		requirePermission(user, "inventario.transferencias.gestionar", "cancelar transferencias");
		const transferencia = await prisma.transferencia.findFirst({
			where: { transferenciaId: id, tenantId },
			include: {
				producto: true,
				origen: true,
				destino: true,
				puntoDeVentaOrigen: true,
				puntoDeVentaDestino: true,
			},
		});
		if (!transferencia)
			throw new ActionError("Transferencia no encontrada", "NOT_FOUND");

		// El soft-delete es idempotente: un reintento no debe volver a mover stock.
		if (transferencia.deletedAt) {
			revalidatePath("/busy/transferencias");
			return { success: true, id, message: "Transferencia ya cancelada" };
		}
		if (transferencia.estado === "CANCELADA") {
			// Compatibilidad con filas legacy CANCELADA sin deletedAt: ocúltala sin stock.
			await prisma.$transaction(async (tx: any) => {
				await tx.transferencia.updateMany({
					where: {
						transferenciaId: id,
						tenantId,
						deletedAt: null,
						estado: "CANCELADA",
					},
					data: { deletedAt: new Date() },
				});
			});
			revalidatePath("/busy/transferencias");
			return { success: true, id, message: "Transferencia ya cancelada" };
		}

		const result = await prisma.$transaction(async (tx: any) => {
			const current = await tx.transferencia.findUnique({
				where: { transferenciaId: id },
				select: {
					tenantId: true,
					deletedAt: true,
					estado: true,
					productoId: true,
					cantidad: true,
					cantidadRecibida: true,
					origenId: true,
					destinoId: true,
					puntoDeVentaOrigenId: true,
					puntoDeVentaDestinoId: true,
				},
			});
			if (!current || current.tenantId !== tenantId)
				throw new ActionError("Transferencia no encontrada", "NOT_FOUND");
			if (current.deletedAt || current.estado === "CANCELADA")
				return { claimed: false as const, idempotent: true as const };

			// Reclamo atómico y tenant-scoped para impedir doble reversión concurrente.
			const claim = await tx.transferencia.updateMany({
				where: {
					transferenciaId: id,
					tenantId,
					deletedAt: null,
					estado: current.estado,
					// PARCIAL puede recibir más unidades sin cambiar de estado.
					cantidadRecibida: current.cantidadRecibida ?? null,
					productoId: current.productoId,
					cantidad: current.cantidad,
					origenId: current.origenId,
					destinoId: current.destinoId,
					puntoDeVentaOrigenId: current.puntoDeVentaOrigenId,
					puntoDeVentaDestinoId: current.puntoDeVentaDestinoId,
				},
				data: { estado: "CANCELADA", deletedAt: new Date() },
			});
			if (claim.count !== 1) {
				const latest = await tx.transferencia.findUnique({
					where: { transferenciaId: id },
					select: { tenantId: true, deletedAt: true, estado: true },
				});
				if (!latest || latest.tenantId !== tenantId)
					throw new ActionError("Transferencia no encontrada", "NOT_FOUND");
				if (latest.deletedAt || latest.estado === "CANCELADA") {
					return { claimed: false as const, idempotent: true as const };
				}
				throw new ActionError(
					"La transferencia cambió; vuelve a cargarla e inténtalo de nuevo",
					"CONFLICT",
				);
			}

			// Revertir stock si la transferencia movió unidades: COMPLETADA movió
			// el total (o lo recibido si llegó por partes) y PARCIAL movió lo
			// recibido hasta el momento (B-2). La misma regla que calcula el
			// aporte al stock del punto de venta, para que ambos caminos no
			// divergan. (PENDIENTE/APROBADA/EN_TRANSITO nunca movieron stock)
			const cantidadMovida = calcularUnidadesMovidas(current);
			if (cantidadMovida > 0) {
				const tipoOrigen = current.origenId
					? ("almacen" as const)
					: ("punto_venta" as const);
				const tipoDestino = current.destinoId
					? ("almacen" as const)
					: ("punto_venta" as const);
				const origenUbicacionId = (current.origenId ||
					current.puntoDeVentaOrigenId)!;
				const destinoUbicacionId = (current.destinoId ||
					current.puntoDeVentaDestinoId)!;

				await upsertStockUbicacion(tx, {
					tenantId,
					productoId: current.productoId,
					tipoUbicacion: tipoOrigen,
					ubicacionId: origenUbicacionId,
					modo: "increment",
					delta: cantidadMovida,
				});
				await upsertStockUbicacion(tx, {
					tenantId,
					productoId: current.productoId,
					tipoUbicacion: tipoDestino,
					ubicacionId: destinoUbicacionId,
					modo: "increment",
					delta: -cantidadMovida,
				});

				// Kardex: compensación de las líneas originales con su costo histórico.
				await revertirMovimientosDeOrigen(tx, {
					tenantId,
					tipoOrigen: "TRANSFERENCIA",
					origenId: id,
					creadoPorId: user.userId,
				});
			}
			return { claimed: true as const };
		});

		if (!result.claimed && result.idempotent) {
			revalidatePath("/busy/transferencias");
			return { success: true, id, message: "Transferencia ya cancelada" };
		}

		revalidatePath("/busy/transferencias");
		return { success: true, id, message: "Transferencia cancelada" };
	},
);

/**
 * @description Aprueba una transferencia PENDIENTE y mueve el stock.
 * Transición: PENDIENTE → APROBADA. El stock se descuenta del origen y se suma al destino.
 */
export const aprobarTransferenciaAction = withAction(
	async (input: AprobarTransferenciaInput, user: AuthenticatedUser) => {
		const parsed = aprobarTransferenciaSchema.parse(input);
		const tenantId = requireTenant(user);
		// B-01: la aprobación es decisión de jefatura (no del operador).
		requirePermission(user, "inventario.transferencias.aprobar", "aprobar transferencias");

		const transferencia = await prisma.transferencia.findFirst({
			where: {
				transferenciaId: parsed.transferenciaId,
				tenantId,
				deletedAt: null,
			},
			include: { producto: true },
		});
		if (!transferencia)
			throw new ActionError("Transferencia no encontrada", "NOT_FOUND");
		if (transferencia.estado !== "PENDIENTE") {
			throw new ActionError(
				`La transferencia está en estado ${transferencia.estado}, solo se pueden aprobar transferencias pendientes`,
				"VALIDATION_ERROR",
			);
		}

		await prisma.$transaction(async (tx: any) => {
			// Claim atómico y tenant-scoped: solo una decisión puede ganar la
			// transición desde PENDIENTE. Si otra decisión (aprobación o
			// rechazo) ganó primero, el count es 0 y se informa CONFLICT en
			// lugar de sobrescribir el estado ya decidido.
			const claim = await tx.transferencia.updateMany({
				where: {
					transferenciaId: parsed.transferenciaId,
					tenantId,
					deletedAt: null,
					estado: "PENDIENTE",
				},
				data: { estado: "APROBADA" },
			});
			if (claim.count !== 1) {
				throw new ActionError(
					"La transferencia cambió; vuelve a cargarla e inténtalo de nuevo",
					"CONFLICT",
				);
			}

			// No mover stock aún — se mueve al completar
		});

		revalidatePath("/busy/transferencias");
		return { success: true, message: "Transferencia aprobada" };
	},
);

/**
 * @description Despacha una transferencia APROBADA hacia su destino.
 * Transición: APROBADA → EN_TRANSITO. No mueve stock — la recepción (completar) lo hace.
 */
export const despacharTransferenciaAction = withAction(
	async (input: AprobarTransferenciaInput, user: AuthenticatedUser) => {
		const parsed = aprobarTransferenciaSchema.parse(input);
		const tenantId = requireTenant(user);
		// B-1: despachar es operativo (gestión); aprobar/rechazar siguen siendo de jefatura.
		requirePermission(user, "inventario.transferencias.gestionar", "despachar transferencias");

		const transferencia = await prisma.transferencia.findFirst({
			where: {
				transferenciaId: parsed.transferenciaId,
				tenantId,
				deletedAt: null,
			},
			select: { transferenciaId: true, estado: true },
		});
		if (!transferencia)
			throw new ActionError("Transferencia no encontrada", "NOT_FOUND");
		if (transferencia.estado !== "APROBADA") {
			throw new ActionError(
				`La transferencia está en estado ${transferencia.estado}, solo se pueden despachar transferencias aprobadas`,
				"VALIDATION_ERROR",
			);
		}

		await prisma.$transaction(async (tx: any) => {
			const claim = await tx.transferencia.updateMany({
				where: {
					transferenciaId: parsed.transferenciaId,
					tenantId,
					deletedAt: null,
					estado: "APROBADA",
				},
				data: { estado: "EN_TRANSITO" },
			});
			if (claim.count !== 1) {
				const current = await tx.transferencia.findUnique({
					where: { transferenciaId: parsed.transferenciaId },
					select: { tenantId: true, deletedAt: true, estado: true },
				});
				if (!current || current.tenantId !== tenantId)
					throw new ActionError("Transferencia no encontrada", "NOT_FOUND");
				if (current.estado === "EN_TRANSITO")
					throw new ActionError("La transferencia ya está en tránsito", "CONFLICT");
				throw new ActionError(
					`La transferencia está en estado ${current.estado}, solo se pueden despachar transferencias aprobadas`,
					"CONFLICT",
				);
			}
		});

		revalidatePath("/busy/transferencias");
		return { success: true, message: "Transferencia despachada" };
	},
);

/**
 * @description Confirma la recepción de una transferencia, moviendo el stock.
 * Transiciones: {APROBADA, EN_TRANSITO, PARCIAL} → COMPLETADA | PARCIAL.
 * El input `cantidadRecibida` son las unidades recibidas en esta recepción y
 * se acumula sobre lo ya recibido: si el acumulado queda por debajo de lo
 * enviado, la transferencia persiste en PARCIAL y admite recepciones
 * adicionales hasta completarse. Cada recepción mueve solo su delta de stock
 * y registra SALIDA-n/ENTRADA-n con n creciente por recepción.
 */
export const completarTransferenciaAction = withAction(
	async (input: CompletarTransferenciaInput, user: AuthenticatedUser) => {
		const parsed = completarTransferenciaSchema.parse(input);
		const tenantId = requireTenant(user);
		// B-2: la recepción mueve stock — exige el permiso operativo de gestión
		// (simétrico con aprobar/rechazar, que exigen el de jefatura).
		requirePermission(user, "inventario.transferencias.gestionar", "completar transferencias");

		const transferencia = await prisma.transferencia.findFirst({
			where: {
				transferenciaId: parsed.transferenciaId,
				tenantId,
				deletedAt: null,
			},
			include: { producto: true },
		});
		if (!transferencia)
			throw new ActionError("Transferencia no encontrada", "NOT_FOUND");
		const clave = parsed.claveRecepcion;
		const solicitada = parsed.cantidadRecibida ?? null;
		type Registro = { solicitada: number | null; parcial: boolean };
		const buscarRegistro = (recepciones: unknown): Registro | undefined => {
			if (!clave) return;
			const registro = (recepciones as Record<string, Registro> | null)?.[clave];
			if (registro && registro.solicitada !== solicitada)
				throw new ActionError("La clave ya corresponde a otra recepción", "CONFLICT");
			return registro;
		};
		const respuesta = (parcial: boolean) => ({
			success: true,
			message: parcial ? "Recepción parcial registrada" : "Transferencia completada",
		});
		const anterior = buscarRegistro(transferencia.recepcionesIdempotentes);
		if (anterior) return respuesta(anterior.parcial);
		if (!["APROBADA", "EN_TRANSITO", "PARCIAL"].includes(transferencia.estado)) {
			throw new ActionError(
				`La transferencia está en estado ${transferencia.estado}, solo se pueden completar transferencias aprobadas, en tránsito o parciales`,
				"VALIDATION_ERROR",
			);
		}

		const {
			cantidad,
			productoId,
			origenId,
			destinoId,
			puntoDeVentaOrigenId,
			puntoDeVentaDestinoId,
		} = transferencia;

		// B-2: recepción acumulativa — se recibe lo que llega en esta entrega.
		const previaRecibida = transferencia.cantidadRecibida ?? 0;
		const pendiente = cantidad - previaRecibida;
		const recibidasAhora = parsed.cantidadRecibida ?? pendiente;
		if (recibidasAhora < 1) {
			throw new ActionError(
				"La cantidad recibida debe ser mayor a cero",
				"VALIDATION_ERROR",
			);
		}
		if (recibidasAhora > pendiente) {
			throw new ActionError(
				`La cantidad recibida (${recibidasAhora}) supera el pendiente (${pendiente}) de las ${cantidad} enviadas`,
				"VALIDATION_ERROR",
			);
		}
		const acumulado = previaRecibida + recibidasAhora;
		const esParcial = acumulado < cantidad;
		const nuevoEstado = esParcial ? "PARCIAL" : "COMPLETADA";

		const result = await prisma.$transaction(async (tx: any) => {
			// Claim condicional: además del estado, exige el valor previo de
			// cantidadRecibida para serializar recepciones concurrentes.
			const claim = await tx.transferencia.updateMany({
				where: {
					transferenciaId: parsed.transferenciaId,
					tenantId,
					deletedAt: null,
					estado: { in: ["APROBADA", "EN_TRANSITO", "PARCIAL"] },
					cantidadRecibida: transferencia.cantidadRecibida ?? null,
					cantidad, productoId, origenId, destinoId,
					puntoDeVentaOrigenId, puntoDeVentaDestinoId,
				},
				data: {
					estado: nuevoEstado,
					cantidadRecibida: acumulado,
					...(clave ? { recepcionesIdempotentes: {
						...(transferencia.recepcionesIdempotentes as Record<string, Registro> | null),
						[clave]: { solicitada, parcial: esParcial },
					} } : {}),
					...(esParcial
						? {
								descripcion: `Recepción parcial: ${acumulado} de ${cantidad} unidades recibidas`,
							}
						: {}),
				},
			});
			if (claim.count !== 1) {
				const current = await tx.transferencia.findUnique({
					where: { transferenciaId: parsed.transferenciaId },
					select: { tenantId: true, deletedAt: true, estado: true, recepcionesIdempotentes: true },
				});
				if (!current || current.tenantId !== tenantId)
					throw new ActionError("Transferencia no encontrada", "NOT_FOUND");
				if (current.deletedAt || current.estado === "CANCELADA")
					throw new ActionError("La transferencia ya no está disponible", "CONFLICT");
				const repetido = buscarRegistro(current.recepcionesIdempotentes);
				if (repetido) return respuesta(repetido.parcial);
				if (!clave && current.estado === "COMPLETADA")
					return { success: true, message: "Transferencia ya completada" };
				throw new ActionError(
					`La transferencia está en estado ${current.estado}, solo se pueden completar transferencias aprobadas, en tránsito o parciales`,
					"CONFLICT",
				);
			}

			// Sincronizar StockUbicacion con el delta de esta recepción
			const origenEsAlmacen = !!origenId;
			const destinoEsAlmacen = !!destinoId;
			const tipoOrigen = origenEsAlmacen
				? ("almacen" as const)
				: ("punto_venta" as const);
			const tipoDestino = destinoEsAlmacen
				? ("almacen" as const)
				: ("punto_venta" as const);
			const origenUbicacionId = (origenId || puntoDeVentaOrigenId)!;
			const destinoUbicacionId = (destinoId || puntoDeVentaDestinoId)!;

			await upsertStockUbicacion(tx, {
				productoId,
				tipoUbicacion: tipoOrigen,
				ubicacionId: origenUbicacionId,
				modo: "increment",
				delta: -recibidasAhora,
			});
			await upsertStockUbicacion(tx, {
				productoId,
				tipoUbicacion: tipoDestino,
				ubicacionId: destinoUbicacionId,
				modo: "increment",
				delta: recibidasAhora,
			});

			// Kardex: secuencia libre por recepción (la clave de evento es
			// idempotente, así que cada entrega nueva necesita un índice
			// distinto y libre).
			const movimientosPrevios = await getMovimientosDeOrigen(tx, {
				tenantId,
				tipoOrigen: "TRANSFERENCIA",
				origenId: transferencia.transferenciaId,
			});
			const nRecepcion = siguienteIndiceKardex(
				movimientosPrevios.map((m) => m.secuencia),
			);

			const costoUnitario = transferencia.costoUnitario ?? transferencia.producto.precioCosto;
			await registrarMovimiento(tx, {
				tenantId,
				productoId,
				tipoOrigen: "TRANSFERENCIA",
				origenId: transferencia.transferenciaId,
				tipoUbicacion: tipoOrigen,
				ubicacionId: origenUbicacionId,
				cantidad: -recibidasAhora,
				costoUnitario,
				secuencia: `SALIDA-${nRecepcion}`,
				creadoPorId: user.userId,
			});
			await registrarMovimiento(tx, {
				tenantId,
				productoId,
				tipoOrigen: "TRANSFERENCIA",
				origenId: transferencia.transferenciaId,
				tipoUbicacion: tipoDestino,
				ubicacionId: destinoUbicacionId,
				cantidad: recibidasAhora,
				costoUnitario,
				secuencia: `ENTRADA-${nRecepcion}`,
				creadoPorId: user.userId,
			});
			return respuesta(esParcial);
		});

		revalidatePath("/busy/transferencias");
		return result;
	},
);

/**
 * @description Rechaza una transferencia PENDIENTE. No mueve stock.
 * Transición: PENDIENTE → RECHAZADA.
 */
export const rechazarTransferenciaAction = withAction(
	async (input: RechazarTransferenciaInput, user: AuthenticatedUser) => {
		const parsed = rechazarTransferenciaSchema.parse(input);
		const tenantId = requireTenant(user);
		// B-01: rechazar también es decisión de jefatura.
		requirePermission(user, "inventario.transferencias.aprobar", "rechazar transferencias");

		const transferencia = await prisma.transferencia.findFirst({
			where: {
				transferenciaId: parsed.transferenciaId,
				tenantId,
				deletedAt: null,
			},
		});
		if (!transferencia)
			throw new ActionError("Transferencia no encontrada", "NOT_FOUND");
		if (transferencia.estado !== "PENDIENTE") {
			throw new ActionError(
				`La transferencia está en estado ${transferencia.estado}, solo se pueden rechazar transferencias pendientes`,
				"VALIDATION_ERROR",
			);
		}

		await prisma.$transaction(async (tx: any) => {
			// Claim atómico y tenant-scoped: el rechazo solo puede proceder
			// desde PENDIENTE y una sola vez. Si otra decisión ganó la carrera,
			// se informa CONFLICT en lugar de sobrescribir el estado.
			const claim = await tx.transferencia.updateMany({
				where: {
					transferenciaId: parsed.transferenciaId,
					tenantId,
					deletedAt: null,
					estado: "PENDIENTE",
				},
				data: {
					estado: "RECHAZADA",
					descripcion: parsed.motivo,
				},
			});
			if (claim.count !== 1) {
				throw new ActionError(
					"La transferencia cambió; vuelve a cargarla e inténtalo de nuevo",
					"CONFLICT",
				);
			}
		});

		revalidatePath("/busy/transferencias");
		return { success: true, message: "Transferencia rechazada" };
	},
);
