"use server";

import { createHash } from "node:crypto";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { withAction, ActionError } from "@/lib/server-actions";
import { prisma } from "@/lib/prisma";
import { Prisma } from "@/generated/prisma/client";
import { serializePrismaData } from "@/lib/prisma-utils";
import { requireTenant, requirePermission, requireFeature } from "@/lib/services/tenant-scope";
import { withPeriodValidation } from "@/lib/services/with-period-validation";
import { registrarMovimiento } from "@/features/inventario/movimientos";
import { getStockTotalProducto } from "@/lib/services/stock-ubicacion-queries";
import { upsertStockUbicacion } from "@/lib/services/stock-ubicacion-service";
import { executeProductInstanceCreationWorkflow } from "@/lib/restock-utils";
import { recordCostChange, CostChangeReason } from "@/lib/cost-history-utils";
import { buildAppliedFxEvidence } from "@/features/contabilidad/domain/fx-evidence";
import { emitirEventoLiquidacion } from "@/features/contabilidad-formal/services/settlement-posting-service";
import { restockSchema } from "./schemas";
import { anularRestockAutorizado } from "./services/restock-reversal";
import type { RestockInput } from "./schemas";
import type { AuthenticatedUser } from "@/lib/auth-middleware";
import type {
	RestockHistoryQueryInput,
	RestockHistoryResponse,
	RestockHistoryItem,
} from "./types";
// ─── Select reutilizable para restock ─────────────────────

const PRODUCTO_RESTOOK_SELECT = {
	id: true,
	nombre: true,
	descripcion: true,
	codigoInterno: true,
	precioCosto: true,
	precioVenta: true,
	stock: true,
	fotos: true,
	categoriaId: true,
	subcategoriaId: true,
	unidadId: true,
	vendorId: true,
	almacenId: true,
	puntoDeVentaId: true,
	tenantId: true,
	proveedorCodigo: true,
	codigoNegocio: true,
	stockMinimo: true,
	esCompuesto: true,
	categoria: { select: { catId: true, nombre: true } },
	unidad: { select: { unidadId: true, simbolo: true } },
	vendor: { select: { vendorId: true, nombre: true } },
	almacen: { select: { almacenId: true, nombre: true } },
} as const;

/**
 * @description Realiza un restock de producto: actualiza stock, crea GastoCompra,
 *   gestiona flujo de pagos (completo o parcial) y maneja conversión de monedas.
 *
 * La reposición, su Kardex y el recibo idempotente se confirman en una sola transacción.
 *
 * @param input - Payload del restock validado con restockSchema
 * @returns { success, data: { producto, gastoCompra } }
 * @throws ActionError en caso de producto no encontrado, cuenta inactiva, etc.
 */
export const restockProductoAction = withAction(
	withPeriodValidation(
		() => new Date(),
		async (input: RestockInput, user: AuthenticatedUser) => {
			requirePermission(user, 'inventario.productos.restock', 'hacer restock de productos');
			const { idempotencyKey, ...parsed } = restockSchema.parse(input);
			const {
				productoId,
				cantidad,
				precioCosto,
				precioVenta,
				descripcion,
				numeroFactura,
				facturaUrl,
				formaPago,
				estado,
				moneda,
				tasaCambio,
				montoConvertido,
				monedaOriginal,
				montoOriginal,
				cuentaId: cuentaIdParam,
				tipoRestock,
			} = parsed;

			const formaPagoFinal = formaPago ?? "PAGO_COMPLETO";
			const estadoFinal = formaPagoFinal === "PAGO_PARCIAL" ? "PENDIENTE" : "PAGADA";
			if (estado !== undefined && estado !== estadoFinal) {
				throw new ActionError("El estado de la compra no coincide con su modalidad de pago.", "INCONSISTENT_PAYMENT_STATE");
			}
			if (formaPagoFinal === "PAGO_PARCIAL") {
				requireFeature(user, "cuentas-pagar", "crear cuentas por pagar desde restock");
			}

			const tenantId = requireTenant(user);

			const result = await prisma.$transaction(
				async (tx) => {
					const key = { tenantId, idempotencyKey };
					const payloadHash = createHash("sha256").update(JSON.stringify(parsed)).digest("hex");
					const claim = await tx.restockIdempotencia.createMany({
						data: { ...key, payloadHash }, skipDuplicates: true,
					});
					if (claim.count === 0) {
						const previous = await tx.restockIdempotencia.findUniqueOrThrow({
							where: { tenantId_idempotencyKey: key },
						});
						if (previous.payloadHash !== payloadHash) {
							throw new ActionError("La clave de reposición ya identifica otra solicitud.", "IDEMPOTENCIA_CONFLICTO");
						}
						if (!previous.resultado) throw new Error("Resultado de reposición ausente");
						return previous.resultado as unknown as typeof actionResult;
					}
					const policy = await tx.tenantAccountingPolicy.findUnique({
						where: { tenantId }, select: { functionalCurrencyCode: true },
					});
					if (!policy) {
						throw new ActionError("Configura la moneda funcional antes de reponer productos.", "MONEDA_FUNCIONAL_NO_CONFIGURADA");
					}
					if (moneda && monedaOriginal && moneda.trim().toUpperCase() !== monedaOriginal.trim().toUpperCase()) {
						throw new ActionError("La moneda de origen es contradictoria", "INCONSISTENT_CONVERSION");
					}
					// Mismo lock que la compra directa: leer saldo y costo solo después de tomarlo.
					await tx.$queryRaw`SELECT "id" FROM "Producto" WHERE "id" = ${productoId} AND "tenantId" = ${tenantId} FOR NO KEY UPDATE`;
					// ── 1. Verificar existencia del producto ──
					const producto = await tx.producto.findUnique({
						where: { id: productoId, tenantId },
						include: {
							categoria: true,
							unidad: true,
							vendor: true,
							almacen: true,
						},
					});

					if (!producto) {
						throw new ActionError("Producto no encontrado", "NOT_FOUND");
					}

					// ── 2. Ejecutar workflow de instancia ──
					const stockAntes = await getStockTotalProducto(tx, { tenantId, productoId });
					const forceNewInstance = tipoRestock === "nueva_instancia";
					const forceSumStock = !forceNewInstance;

					const workflowResult = executeProductInstanceCreationWorkflow({
						currentProduct: {
							id: producto.id,
							nombre: producto.nombre,
							descripcion: producto.descripcion,
							codigoInterno: producto.codigoInterno,
							precioCosto: producto.precioCosto,
							precioVenta: producto.precioVenta,
							stock: stockAntes,
							stockMinimo: producto.stockMinimo,
							fotos: producto.fotos || [],
							categoriaId: producto.categoriaId,
							unidadId: producto.unidadId,
							vendorId: producto.vendorId,
							almacenId: producto.almacenId,
							puntoDeVentaId: producto.puntoDeVentaId,
						},
						restockQuantity: cantidad,
						newCostPrice: precioCosto,
						newSellingPrice: precioVenta,
						forceNewInstance,
						forceSumStock,
					});

					const hojas: Array<{ id: string; delta: number }> = [];
					const onDetalleDelta = (id: string, delta: number) => hojas.push({ id, delta });
					let updatedProducto: typeof producto | null = null;
					let newProductInstance: typeof producto | null = null;
					let gastoCompra: Awaited<ReturnType<typeof tx.gastoCompra.create>>;
					let compraProducto: Awaited<
						ReturnType<typeof tx.compraProducto.create>
					> | null = null;

					const now = new Date();
					const periodo = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;

					// ── 3a. Crear nueva instancia si aplica ──
					if (workflowResult.needsNewInstance && workflowResult.newInstance) {
						// Copiar precios de listas desde el producto original
						const preciosOriginales = await tx.precioProducto.findMany({
							where: { productoId: producto.id },
							select: { listaPrecioId: true, precio: true },
						});

						newProductInstance = await tx.producto.create({
							data: {
								...workflowResult.newInstance.data,
								tenantId,
								productoPadreId: producto.id, // Vincular con el producto original
								...(preciosOriginales.length > 0
									? {
											precios: {
												create: preciosOriginales.map((p) => ({
													listaPrecioId: p.listaPrecioId,
													precio: p.precio,
												})),
											},
										}
									: {}),
							},
							include: {
								categoria: true,
								unidad: true,
								vendor: true,
								almacen: true,
							},
						});

						const targetProducto = newProductInstance;
						const costPrice = precioCosto ?? targetProducto.precioCosto;
						const totalCost = new Prisma.Decimal(costPrice).times(cantidad).toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP).toNumber();

						// GastoCompra asociado a la nueva instancia
						gastoCompra = await tx.gastoCompra.create({
							data: {
								productoId: targetProducto.id,
								vendorId: targetProducto.vendorId!,
								cantidad,
								precioUnitario: costPrice,
								total: totalCost,
								fechaCompra: now,
								descripcion:
									descripcion || `Restock - ${targetProducto.nombre}`,
								periodo,
								numeroFactura: numeroFactura || undefined,
								tenantId,
							},
						});

						// CompraProducto asociado
						if (tx.compraProducto?.create) {
							compraProducto = await tx.compraProducto.create({
								data: {
									productoId: targetProducto.id,
									proveedorId: targetProducto.vendorId ?? "",
									numeroFactura: numeroFactura || "",
									facturaUrl: facturaUrl || "",
									cantidad,
									precioUnitario: costPrice,
									total: totalCost,
									formaPago: formaPagoFinal,
									estado: estadoFinal,
									tipoOperacion: "RESTOCK",
									descripcion:
										descripcion || `Restock - ${targetProducto.nombre}`,
									fechaCompra: now,
									gastoCompraId: gastoCompra.gastoCompraId,
									tenantId,
								},
							});
						}

						// ── Upsert StockUbicacion para la nueva instancia ──
						await upsertStockUbicacion(tx, {
							productoId: targetProducto.id,
							tipoUbicacion: "almacen",
							ubicacionId: targetProducto.almacenId!,
							modo: "increment",
							delta: cantidad,
							onDetalleDelta,
						});

						// ── Flujo de pagos para nueva instancia ──
						const targetProductoFinal = targetProducto;

						await handlePaymentInTransaction(tx, {
							formaPagoFinal,
							cuentaIdParam,
							totalCost,
							monedaOriginal: monedaOriginal ?? moneda,
							functionalCurrency: policy.functionalCurrencyCode,
							montoOriginal,
							tasaCambio,
							montoConvertido,
							periodo,
							productoNombre: targetProductoFinal.nombre,
							userId: user.userId,
							gastoCompraId: gastoCompra.gastoCompraId,
							vendorId: targetProductoFinal.vendorId!,
							vendorNombre:
								targetProductoFinal.vendor?.nombre ||
								"Proveedor no especificado",
							numeroFactura,
							now,
							compraProductoId: compraProducto?.compraProductoId,
							tenantId,
						});
					} else {
						// ── 3b. Actualizar stock del producto original ──
						const updateData: Record<string, unknown> = {
							stock: stockAntes + cantidad,
						};
						if (precioCosto !== undefined) {
							updateData.precioCosto =
								workflowResult.originalProductUpdate.newPrecioCosto;
						}
						if (precioVenta !== undefined) {
							updateData.precioVenta = new Prisma.Decimal(workflowResult.originalProductUpdate.newPrecioVenta)
								.toDecimalPlaces(0, Prisma.Decimal.ROUND_HALF_UP).toNumber();
						}

						updatedProducto = await tx.producto.update({
							where: { id: productoId },
							data: updateData,
							include: {
								categoria: true,
								unidad: true,
								vendor: true,
								almacen: true,
							},
						});

						// Upsert StockUbicacion
						await upsertStockUbicacion(tx, {
							productoId,
							tipoUbicacion: "almacen",
							ubicacionId: producto.almacenId!,
							modo: "increment",
							delta: cantidad,
							onDetalleDelta,
						});

						// Registrar cambio de precio en historial
						if (precioCosto !== undefined || precioVenta !== undefined) {
							try {
								await recordCostChange(
									tx as any,
									{
										productoId: producto.id,
										oldPrecioCosto: producto.precioCosto,
										newPrecioCosto: updatedProducto.precioCosto,
										oldPrecioVenta: producto.precioVenta,
										newPrecioVenta: updatedProducto.precioVenta,
										reason: CostChangeReason.RESTOCK,
										changedBy:
											((user as unknown as Record<string, unknown>).userId as string) ||
											"system",
										notes: `Restock x${cantidad} - ${descripcion || ""}`.trim(),
									},
								);
							} catch (_chErr) {
								console.error(
									"Error registrando cost history (no bloqueante):",
									_chErr,
								);
							}
						}

						const costPrice = precioCosto ?? producto.precioCosto;
						const totalCost = new Prisma.Decimal(costPrice).times(cantidad).toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP).toNumber();

						// GastoCompra
						gastoCompra = await tx.gastoCompra.create({
							data: {
								productoId: producto.id,
								vendorId: producto.vendorId!,
								cantidad,
								precioUnitario: costPrice,
								total: totalCost,
								fechaCompra: now,
								descripcion: descripcion || `Restock - ${producto.nombre}`,
								periodo,
								numeroFactura: numeroFactura || undefined,
								tenantId,
							},
						});

						// CompraProducto
						if (tx.compraProducto?.create) {
							compraProducto = await tx.compraProducto.create({
								data: {
									productoId: producto.id,
									proveedorId: producto.vendorId ?? "",
									numeroFactura: numeroFactura || "",
									facturaUrl: facturaUrl || "",
									cantidad,
									precioUnitario: costPrice,
									total: totalCost,
									formaPago: formaPagoFinal,
									estado: estadoFinal,
									tipoOperacion: "RESTOCK",
									descripcion: descripcion || `Restock - ${producto.nombre}`,
									fechaCompra: now,
									gastoCompraId: gastoCompra.gastoCompraId,
									tenantId,
								},
							});
						}

						// ── Flujo de pagos ──
						await handlePaymentInTransaction(tx, {
							formaPagoFinal,
							cuentaIdParam,
							totalCost,
							monedaOriginal: monedaOriginal ?? moneda,
							functionalCurrency: policy.functionalCurrencyCode,
							montoOriginal,
							tasaCambio,
							montoConvertido,
							periodo,
							productoNombre: producto.nombre,
							userId: user.userId,
							gastoCompraId: gastoCompra.gastoCompraId,
							vendorId: producto.vendorId!,
							vendorNombre:
								producto.vendor?.nombre || "Proveedor no especificado",
							numeroFactura,
							now,
							compraProductoId: compraProducto?.compraProductoId,
							tenantId,
						});
					}

					const productoFinal = (updatedProducto ?? newProductInstance)!;
					if (hojas.length !== 1 || hojas[0].delta !== cantidad) {
						throw new ActionError("No se pudo verificar la hoja de reposición.", "STOCK_DETALLE_INCONSISTENTE");
					}
					const movimiento = await registrarMovimiento(tx, {
						tenantId, productoId: productoFinal.id, tipoOrigen: "COMPRA",
						origenId: gastoCompra.gastoCompraId, tipoUbicacion: "almacen",
						ubicacionId: productoFinal.almacenId, ubicacionHijaId: hojas[0].id, cantidad,
						costoUnitario: Number(gastoCompra.precioUnitario), creadoPorId: user.userId, createdAt: now,
					});
					if (!compraProducto) throw new Error("Compra de reposición ausente");
					const detalle = await tx.stockUbicacionDetalle.findFirstOrThrow({ where: { tenantId, productoId: productoFinal.id,
						almacenId: productoFinal.almacenId, ubicacionHijaId: hojas[0].id } });
					await tx.lote.create({
						data: {
							tenantId, productoId: productoFinal.id,
							restockId: compraProducto.compraProductoId,
							codigo: `RESTOCK-${compraProducto.compraProductoId}`,
							cantidadInicial: cantidad, cantidadDisponible: cantidad,
							// El gasto ya registra el costo unitario en moneda funcional, no el promedio ni la moneda de pago.
							costoRestock: gastoCompra.precioUnitario,
							monedaRestock: policy.functionalCurrencyCode,
							restockReversalSnapshot: {
								version: 1, sourceProductId: producto.id, movimientoId: movimiento.id,
								ubicacionId: productoFinal.almacenId, ubicacionHijaId: hojas[0].id,
								hoja: { id: detalle.id, cantidad: detalle.cantidad, reservada: detalle.cantidadReservada,
									disponible: detalle.cantidadDisponible, updatedAt: detalle.updatedAt.toISOString() },
								before: newProductInstance ? null : {
									stock: stockAntes, precioCosto: producto.precioCosto, precioVenta: producto.precioVenta,
								},
								after: {
									stock: productoFinal.stock, precioCosto: productoFinal.precioCosto, precioVenta: productoFinal.precioVenta,
									updatedAt: productoFinal.updatedAt.toISOString(), unidadId: productoFinal.unidadId,
									productoPadreId: productoFinal.productoPadreId,
								},
							},
							createdAt: now,
						},
					});
					const actionResult = {
						producto: productoFinal,
						gastoCompra,
						productInstance: newProductInstance,
						weightedAverages: {
							precioCosto: workflowResult.weightedAverages.costPrice.weightedAverage,
							precioVenta: workflowResult.weightedAverages.sellingPrice.weightedAverage,
						},
						restockDetails: {
							cantidadAnterior: stockAntes,
							cantidadNueva: productoFinal.stock,
							cantidadAgregada: cantidad,
							costoTotal: Number(gastoCompra.total),
							...(workflowResult.reason ? { reason: workflowResult.reason } : {}),
						},
					};
					await tx.restockIdempotencia.update({
						where: { tenantId_idempotencyKey: key },
						data: { resultado: JSON.parse(JSON.stringify(serializePrismaData(actionResult))) },
					});
					return actionResult;
				},
				{ maxWait: 5000, timeout: 10000 },
			);

			revalidatePath("/busy/products");
			return result;
		},
	),
);

// ─── Helpers para restock (no exportados) ──────────────────

/**
 * Parámetros para el flujo de pagos dentro de la transacción de restock.
 */
interface PaymentParams {
	formaPagoFinal: string;
	cuentaIdParam?: string;
	totalCost: number;
	functionalCurrency: string;
	monedaOriginal?: string;
	montoOriginal?: number;
	tasaCambio?: number;
	montoConvertido?: number;
	periodo: string;
	productoNombre: string;
	userId: string;
	gastoCompraId: string;
	vendorId: string;
	vendorNombre: string;
	numeroFactura?: string;
	now: Date;
	compraProductoId?: string;
	tenantId: string;
}

/**
 * @description Maneja el flujo de pagos (PAGO_COMPLETO o PAGO_PARCIAL)
 *   dentro de una transacción Prisma.
 *
 * - PAGO_COMPLETO: crea ReconciliacionGasto, decrementa saldo bancario.
 * - PAGO_PARCIAL: crea CuentaPorPagar.
 */
async function handlePaymentInTransaction(
	tx: Prisma.TransactionClient,
	params: PaymentParams,
): Promise<void> {
	const {
		formaPagoFinal,
		cuentaIdParam,
		totalCost,
		functionalCurrency,
		monedaOriginal,
		montoOriginal,
		tasaCambio,
		montoConvertido,
		periodo,
		productoNombre,
		userId,
		gastoCompraId,
		vendorId,
		vendorNombre,
		numeroFactura,
		now,
		compraProductoId,
		tenantId,
	} = params;

	const currency = (monedaOriginal ?? functionalCurrency).trim().toUpperCase();
	const foreign = currency !== functionalCurrency;
	if (foreign && (montoOriginal == null || tasaCambio == null)) {
		throw new ActionError("Se requiere importe original y tasa de cambio", "FX_EVIDENCE_REQUIRED");
	}
	if (foreign && !(await tx.moneda.findUnique({ where: { codigo: currency }, select: { isActive: true } }))?.isActive) {
		throw new ActionError("La moneda de origen no está disponible", "FX_CURRENCY_INVALID");
	}
	const originalAmount = montoOriginal ?? totalCost;
	// CxP conserva la tasa a 10 decimales y el valor funcional a 4.
	const rate = foreign ? Number(tasaCambio!.toFixed(10)) : 1;
	const matchesCost = (amount: number) => Number.isFinite(amount) && new Prisma.Decimal(amount).toDecimalPlaces(4).eq(totalCost);
	if (rate <= 0 || (!foreign && tasaCambio != null && tasaCambio !== 1)
		|| !matchesCost(new Prisma.Decimal(originalAmount).times(rate).toNumber())
		|| (foreign && !matchesCost(new Prisma.Decimal(originalAmount).times(tasaCambio!).toNumber()))
		|| (montoConvertido != null && !matchesCost(montoConvertido))) {
		throw new ActionError("El monto convertido no coincide con el costo de reposición", "INCONSISTENT_CONVERSION");
	}
	const { rateEffectiveAt, ...evidence } = buildAppliedFxEvidence({
		originalAmount, originalCurrency: currency, functionalCurrency,
		exchangeRate: rate, convertedAmount: totalCost, rateEffectiveAt: now, source: "restock-payment",
	});
	const conversion = { montoConvertido: totalCost, tasaCambio: rate, fxEvidence: {
		...evidence, ...(rateEffectiveAt ? { rateEffectiveAt: new Date(rateEffectiveAt) } : {}),
	} };

	const canRun =
		!!tx.tipoPago?.findFirst &&
		!!tx.cuentaBancaria?.findUnique &&
		!!tx.reconciliacionGasto?.create &&
		!!tx.cuentaBancaria?.update &&
		!!tx.cuentaPorPagar?.create;

	if (formaPagoFinal === "PAGO_COMPLETO" && canRun) {
		let cuentaId = cuentaIdParam;

		// Resolver cuenta por defecto si no se especificó
		if (!cuentaId) {
			const tipoPago = await tx.tipoPago.findFirst({
				where: { isActive: true, tenantId },
				orderBy: { createdAt: "asc" },
				select: { tipoId: true, cuentaDefecto: true },
			});

			if (tipoPago) {
				cuentaId = tipoPago.cuentaDefecto ?? undefined;
				if (!cuentaId) {
					const fallback = await tx.cuentaBancaria.findFirst({
						where: { isActive: true, tenantId, moneda: functionalCurrency },
						orderBy: { createdAt: "asc" },
						select: { cuentaId: true },
					});
					cuentaId = fallback?.cuentaId;
				}
			}
		}

		if (!cuentaId) {
			throw new ActionError(
				"No hay cuentas bancarias activas disponibles",
				"PAYMENT_ACCOUNT_MISSING",
			);
		}

		const cuentaBancaria = await tx.cuentaBancaria.findUnique({
			where: { cuentaId, tenantId },
			select: { cuentaId: true, isActive: true, tipoCuenta: true, moneda: true },
		});

		if (!cuentaBancaria || !cuentaBancaria.isActive) {
			throw new ActionError(
				"La cuenta bancaria seleccionada no está activa",
				"INACTIVE_ACCOUNT",
			);
		}

		if (cuentaBancaria.moneda !== functionalCurrency) {
			throw new ActionError("La cuenta debe estar en la moneda funcional", "PAYMENT_ACCOUNT_CURRENCY_MISMATCH");
		}

		const tipoPagoData = await tx.tipoPago.findFirst({
			where: { isActive: true, tenantId },
			orderBy: { createdAt: "asc" },
			select: { tipoId: true },
		});

		const saldoADescontar = conversion.montoConvertido;

		const reconciliacion = await tx.reconciliacionGasto.create({
			data: {
				tipoGasto: "compra",
				referenciaId: gastoCompraId,
				cuentaId,
				tipoPagoId: tipoPagoData?.tipoId ?? "",
				gastoCompraId,
				monto: originalAmount,
				montoBanco: String(saldoADescontar),
				monedaBanco: cuentaBancaria.moneda,
				fechaReconciliacion: now,
				moneda: currency,
				tasaCambio: conversion.tasaCambio,
				montoConvertido: conversion.montoConvertido,
				...conversion.fxEvidence,
				descripcion: `Restock pagado - ${productoNombre}`,
				periodo,
				estado: "PAGADA",
				reconciliadoPor: userId || "system",
				tenantId,
			},
		});

		await tx.cuentaBancaria.update({
			where: { cuentaId, tenantId, isActive: true, moneda: functionalCurrency },
			data: { saldo: { decrement: saldoADescontar } },
		});

		await emitirEventoLiquidacion(
			tx,
			{ tenantId, userId },
			{
				tipo: "PAGO_CXP",
				reconciliacion,
				treasuryAccountType: cuentaBancaria.tipoCuenta,
				referencia: gastoCompraId,
				descripcion: `Restock pagado - ${productoNombre}`,
			},
		);
	} else if (formaPagoFinal === "PAGO_PARCIAL" && canRun) {
		const { functionalCurrency: monedaFuncional, ...fxEvidence } = conversion.fxEvidence;

		const cuentaPorPagar = await tx.cuentaPorPagar.create({
			data: {
				numeroFactura: numeroFactura || `RESTOCK-${now.getTime()}`,
				tipo: "compra",
				gastoCompraId,
				proveedorId: vendorId,
				proveedorNombre: vendorNombre,
				montoDeuda: originalAmount,
				montoDeudaFuncional: conversion.montoConvertido,
				montoPagadoFuncional: 0,
				monedaOriginal: currency,
				monedaFuncional,
				tasaCambio: conversion.tasaCambio,
				...fxEvidence,
				montoPagado: 0,
				saldoPendiente: originalAmount,
				moneda: currency,
				fechaEmision: now,
				estado: "PENDIENTE",
				tenantId,
			},
		});

		// Vincular CompraProducto con CuentaPorPagar
		if (compraProductoId && tx.compraProducto?.update) {
			await tx.compraProducto.update({
				where: { compraProductoId },
				data: {
					cuentaPorPagarId: cuentaPorPagar.cuentaPorPagarId,
				},
			});
		}
	}
}


export const anularRestockAction = withAction(async (input: { id: string; motivo: string }, user: AuthenticatedUser) => {
  const resultado = await anularRestockAutorizado(input, user);
  revalidatePath("/busy/products");
  revalidatePath("/busy/compras-productos");
  return resultado;
});
