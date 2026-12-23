/**
 * @description Server Actions para Reconciliación (ventas, servicios, gastos).
 */
"use server";

import { revalidatePath } from "next/cache";
import { withAction, ActionError } from "@/lib/server-actions";
import { prisma } from "@/lib/prisma";
import { Prisma } from "@/generated/prisma/client";
import { requireFeature, requireTenant } from "@/lib/services/tenant-scope";
import { withPeriodValidation } from "@/lib/services/with-period-validation";
import {
	applyPagoGastoWorkflow,
	isGastoWorkflowError,
} from "@/lib/services/pago-gastos-workflow";
import { AuditLogService } from "@/lib/services/audit-log-service";
import { queryPendingExpenseRows, calculatePendingExpenseTotals, calculateOpenExpenseBalance, calculateOpenExpenseBalanceFromAppliedAmount } from "./services/pending-expense-balances";
import type { AuthenticatedUser } from "@/lib/auth-middleware";
import {
	validateServiceCollectionInput,
	AccountingReconciliationService,
	assertPendingSaleFxEvidence,
	appliedSaleReconciliationAmountSql,
	type SaleReconciliationInput,
} from "@/features/contabilidad/services/accounting-reconciliation-service";
import {
	getReconciliationStats,
} from "@/features/contabilidad/services/reconciliation-stats-service";
import { guardAccountingWriteInTransaction } from "@/features/contabilidad/services/period-close-write-guard";
import { getPayrollPaymentAmount } from "@/features/pago-salario/payroll-amounts";

// ─── Stats Hub ────────────────────────────────────────────

export const getReconciliacionStatsAction = withAction(
	async (_input: void, user: AuthenticatedUser) => {
		requireFeature(user, 'contabilidad', 'consultar el estado de reconciliación');
		const tenantId = requireTenant(user);
		return getReconciliationStats({ tenantId });
	},
);

// ─── Ventas ────────────────────────────────────────────────

export const getVentasPendientesAction = withAction(
	async (
		params: {
			fechaInicio?: string;
			fechaFin?: string;
			puntoDeVentaId?: string;
			page?: number;
			limit?: number;
		} = {},
		user: AuthenticatedUser,
	) => {
		requireFeature(user, 'contabilidad', 'consultar reconciliación de ventas');
		const tenantId = requireTenant(user);
		const page = params.page || 1;
		const limit = Math.min(200, params.limit || 50);
		const skip = (page - 1) * limit;

		// Build WHERE clause for raw SQL
		const whereParts: Prisma.Sql[] = [
			Prisma.sql`v."tenantId" = ${tenantId}`,
			Prisma.sql`v."deletedAt" IS NULL`,
			Prisma.sql`v."estado" IN ('ENTREGADA', 'FACTURADA')`,
			Prisma.sql`NOT EXISTS (
				SELECT 1
				FROM "facturas" f
				JOIN "CuentaPorCobrar" cxc ON cxc."facturaId" = f."idFactura"
				WHERE f."ventaId" = v."ventaId"
					AND cxc."tenantId" = ${tenantId}
					AND cxc."estado" IN (
						${`PENDIENTE`}::"EstadoCuentaPorCobrar",
						${`PARCIAL`}::"EstadoCuentaPorCobrar"
					)
			)`,
		];
		if (params.fechaInicio)
			whereParts.push(
				Prisma.sql`v."createdAt" >= ${new Date(params.fechaInicio)}`,
			);
		if (params.fechaFin) {
			const fechaFinDate = new Date(params.fechaFin);
			fechaFinDate.setUTCHours(23, 59, 59, 999);
			whereParts.push(Prisma.sql`v."createdAt" <= ${fechaFinDate}`);
		}
		if (params.puntoDeVentaId)
			whereParts.push(
				Prisma.sql`v."puntoDeVentaId" = ${params.puntoDeVentaId}`,
			);

		const whereSql =
			whereParts.length > 0
				? Prisma.sql`WHERE ${Prisma.join(whereParts, " AND ")}`
				: Prisma.sql``;

		const { pendingRows, totalRows } = await prisma.$transaction(async (tx) => {
			await assertPendingSaleFxEvidence(tx, whereSql);

		// Step 1: Get ventaIds that still have pending balance using raw SQL
		// (LEFT JOIN with ReconciliacionVenta, HAVING total - totalPagado > 0.1)
		const pendingRows = await tx.$queryRaw<
			Array<{ ventaId: string; totalPagado: number }>
		>(Prisma.sql`
    SELECT v."ventaId",
      COALESCE(SUM(
        ${appliedSaleReconciliationAmountSql}
      ), 0)::double precision AS "totalPagado"
    FROM "Venta" v
    LEFT JOIN "ReconciliacionVenta" rv
      ON rv."ventaId" = v."ventaId" AND rv."tenantId" = v."tenantId"
    ${whereSql}
    GROUP BY v."ventaId", v."total", v."createdAt"
    HAVING (COALESCE(v."total", 0) - COALESCE(SUM(
      ${appliedSaleReconciliationAmountSql}
    ), 0)) > 0.1
    ORDER BY v."createdAt" DESC
    OFFSET ${skip} LIMIT ${limit}
  `);

		// Count total pending for pagination
		const totalRows = await tx.$queryRaw<
			Array<{ total: bigint; saldoPendiente: number }>
		>(Prisma.sql`
    SELECT COUNT(*)::bigint AS total,
      COALESCE(SUM(pendientes.saldo), 0)::double precision AS "saldoPendiente"
      FROM (
      SELECT v."ventaId", COALESCE(v."total", 0) - COALESCE(SUM(
        ${appliedSaleReconciliationAmountSql}
      ), 0) AS saldo
      FROM "Venta" v
      LEFT JOIN "ReconciliacionVenta" rv
        ON rv."ventaId" = v."ventaId" AND rv."tenantId" = v."tenantId"
      ${whereSql}
      GROUP BY v."ventaId", v."total"
      HAVING (COALESCE(v."total", 0) - COALESCE(SUM(
        ${appliedSaleReconciliationAmountSql}
      ), 0)) > 0.1
    ) AS pendientes
		`);
			return { pendingRows, totalRows };
		}, {
			isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
			timeout: 30_000,
		});

		const total = Number(totalRows[0]?.total || 0);
		const saldoPendienteTotal = Number(totalRows[0]?.saldoPendiente || 0);
		const ventaIds = pendingRows.map((r) => r.ventaId);

		if (ventaIds.length === 0) {
			return {
				ventas: [],
				saldoPendienteTotal,
				pagination: {
					page,
					limit,
					total,
					totalPages: Math.ceil(total / limit),
				},
			};
		}

		// Step 2: Fetch full venta records with includes
		const ventasRaw = await prisma.venta.findMany({
			where: { ventaId: { in: ventaIds }, tenantId, deletedAt: null, estado: { in: ["ENTREGADA", "FACTURADA"] } },
			include: {
				cliente: { select: { clienteId: true, nombre: true } },
				puntoDeVenta: { select: { nombre: true } },
			},
		});

		// Step 3: Merge pending balance into each venta
		const pagosMap = new Map(
			pendingRows.map((r) => [r.ventaId, Number(r.totalPagado || 0)]),
		);
		const ventasMap = new Map(ventasRaw.map((v) => [v.ventaId, v]));

		const ventas = ventaIds
			.map((ventaId) => {
				const venta = ventasMap.get(ventaId);
				if (!venta) return null;
				const totalVenta = Number(venta.total || 0);
				const totalPagado = pagosMap.get(ventaId) || 0;
				return {
					...venta,
					total: totalVenta,
					totalPagado,
					saldoPendiente: Math.max(0, totalVenta - totalPagado),
				};
			})
			.filter(Boolean);

		return {
			ventas,
			saldoPendienteTotal,
			pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
		};
	},
);

export const getHistorialReconciliacionVentasAction = withAction(
	async (
		params: {
			fechaInicio?: string;
			fechaFin?: string;
			cuentaId?: string;
		} = {},
		user: AuthenticatedUser,
	) => {
		requireFeature(user, 'contabilidad', 'consultar historial de reconciliación de ventas');
		const tenantId = requireTenant(user);
		const where: any = { tenantId };
		if (params.cuentaId) where.cuentaId = params.cuentaId;
		if (params.fechaInicio || params.fechaFin) {
			where.fechaReconciliacion = {};
			if (params.fechaInicio)
				where.fechaReconciliacion.gte = new Date(params.fechaInicio);
			if (params.fechaFin)
				where.fechaReconciliacion.lte = new Date(params.fechaFin);
		}
		const reconciliaciones = await prisma.reconciliacionVenta.findMany({
			where,
			orderBy: { fechaReconciliacion: "desc" },
			take: 100,
			include: {
				venta: { select: { ventaId: true, total: true } },
				cuentaBancaria: { select: { nombreBanco: true } },
				tipoPago: { select: { nombre: true } },
			},
		});
		const porMoneda = await prisma.reconciliacionVenta.groupBy({
			by: ["moneda"],
			where,
			_sum: { monto: true },
		});
		const porTipoDePago = await prisma.reconciliacionVenta.groupBy({
			by: ["tipoPagoId"],
			where,
			_sum: { monto: true },
		});
		return {
			reconciliaciones: reconciliaciones.map((r) => ({
				...r,
				monto: Number(r.monto),
				tasaCambio: r.tasaCambio ? Number(r.tasaCambio) : null,
				montoConvertido: r.montoConvertido ? Number(r.montoConvertido) : null,
				venta: r.venta
					? { ...r.venta, total: Number(r.venta.total) }
					: undefined,
			})),
			estadisticas: {
				montoTotal: reconciliaciones.reduce(
					(s: number, r: any) => s + Number(r.monto),
					0,
				),
				montoConvertidoTotal: reconciliaciones.reduce(
					(s: number, r: any) => s + Number(r.montoConvertido ?? 0),
					0,
				),
				porMoneda,
				porTipoDePago,
			},
			pagination: {},
		};
	},
);

export const reconciliarVentaAction = withAction(
  withPeriodValidation(
    (input: SaleReconciliationInput) => input.fechaReconciliacion ? new Date(input.fechaReconciliacion) : new Date(),
    async (input: SaleReconciliationInput, user: AuthenticatedUser) => {
      requireFeature(user, 'contabilidad', 'reconciliar ventas');
      const result = await AccountingReconciliationService.reconcileSale({ input, user });
      revalidatePath('/busy/contabilidad/reconciliacion');
      revalidatePath('/busy/contabilidad/cuentas-por-cobrar');
      revalidatePath('/busy/contabilidad');
      return result;
    },
  ),
);

// ─── Servicios ─────────────────────────────────────────────

export const getServiciosPendientesAction = withAction(
	async (
		params: {
			fechaDesde?: string;
			fechaHasta?: string;
			page?: number;
			limit?: number;
		} = {},
		user: AuthenticatedUser,
	) => {
		requireFeature(user, 'servicios', 'consultar reconciliación de servicios');
		const tenantId = requireTenant(user);
		const where: any = {
			tenantId,
			reconciliado: null,
		};
		if (params.fechaDesde || params.fechaHasta) {
			where.createdAt = {};
			if (params.fechaDesde) where.createdAt.gte = new Date(params.fechaDesde);
			if (params.fechaHasta) where.createdAt.lte = new Date(params.fechaHasta);
		}
		const page = params.page || 1;
		const limit = params.limit || 50;
		const [ventaServicios, total] = await Promise.all([
			prisma.ventaServicios.findMany({
				where,
				orderBy: { createdAt: "desc" },
				skip: (page - 1) * limit,
				take: limit,
				include: {
					cliente: { select: { nombre: true } },
					servicio: {
						select: {
							nombre: true,
							descripcion: true,
							precio: true,
							moneda: true,
						},
					},
				},
			}),
			prisma.ventaServicios.count({
				where,
			}),
		]);
		return {
			ventaServicios: ventaServicios.map((vs) => ({
				...vs,
				servicio: vs.servicio
					? { ...vs.servicio, precio: Number(vs.servicio.precio) }
					: undefined,
			})),
			pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
		};
	},
);

export const getHistorialReconciliacionServiciosAction = withAction(
	async (
		params: {
			fechaDesde?: string;
			fechaHasta?: string;
			cuentaId?: string;
		} = {},
		user: AuthenticatedUser,
	) => {
		requireFeature(user, 'servicios', 'consultar historial de reconciliación de servicios');
		const tenantId = requireTenant(user);
		const where: any = { tenantId };
		if (params.cuentaId) where.cuentaId = params.cuentaId;
		if (params.fechaDesde || params.fechaHasta) {
			where.fechaReconciliacion = {};
			if (params.fechaDesde)
				where.fechaReconciliacion.gte = new Date(params.fechaDesde);
			if (params.fechaHasta)
				where.fechaReconciliacion.lte = new Date(params.fechaHasta);
		}
		const reconciliaciones = await prisma.reconciliacionServicio.findMany({
			where,
			orderBy: { fechaReconciliacion: "desc" },
			take: 100,
			include: {
				ventasServicio: { select: { ventaServicioId: true } },
				cuentaBancaria: { select: { nombreBanco: true } },
				tipoPago: { select: { nombre: true } },
			},
		});
		return {
			reconciliaciones: reconciliaciones.map((r) => ({
				...r,
				monto: Number(r.monto),
				tasaCambio: r.tasaCambio ? Number(r.tasaCambio) : null,
				montoConvertido: r.montoConvertido ? Number(r.montoConvertido) : null,
			})),
			estadisticas: {},
			pagination: {},
		};
	},
);

export const reconciliarServicioAction = withAction(
	withPeriodValidation(
		(input) => {
			validateServiceCollectionInput(input);
			return input.fechaReconciliacion ? new Date(input.fechaReconciliacion) : new Date();
		},
		async (
			input: {
				ventaServicioId: string;
				distribuciones: Array<{
					cuentaId: string;
					tipoPagoId: string;
					monto: number;
					moneda?: string;
					tasaCambio?: number;
					observaciones?: string;
				}>;
				fechaReconciliacion?: string;
			},
			user: AuthenticatedUser,
		) => {
			const result = await AccountingReconciliationService.reconcileService({ input, user });

			AuditLogService.log({
				accion: "CREATE",
				entidad: "RECONCILIACION",
				entidadId: `SERV-${input.ventaServicioId}`,
				usuarioId: user.userId,
				detalles: {
					tipo: "SERVICIO",
					ventaServicioId: input.ventaServicioId,
					distribuciones: input.distribuciones,
				},
			}).catch((err) => console.error("[AuditLog] Error logging reconciliacion servicio:", err));

			revalidatePath("/busy/contabilidad/reconciliacion");
			revalidatePath("/busy/contabilidad");
			return result;
		},
	),
);

// ─── Gastos ────────────────────────────────────────────────

export const getGastosPendientesAction = withAction(
	async (
		params: {
			fechaDesde?: string;
			fechaHasta?: string;
			tipoGasto?: string;
			soloNoReconciliados?: boolean;
			page?: number;
			limit?: number;
		} = {},
		user: AuthenticatedUser,
	) => {
		requireFeature(user, 'contabilidad', 'consultar reconciliación de gastos');
		const tenantId = requireTenant(user);

		const { gastosDERaw: gastosDE, gastosCompraRaw: gastosCompra, pagosSalarioRaw: pagosSalario, comprasServicioRaw: comprasServicio, ventasServicioRaw: ventasServicio, reconciliadosServicioIds, reconciliadosVentaServicioIds } = await queryPendingExpenseRows({ ...params, tenantId });
		const page = params.page || 1;
		const limit = params.limit || 50;

		const { totalFuncionalByService, totalFuncionalByPurchase, costoFuncionalBySaleService, appliedByService, appliedBySaleService, comprasServicioFiltradas, ventasServicioFiltradas } = await calculatePendingExpenseTotals({ ...params, tenantId }, { gastosCompra, comprasServicio, ventasServicio, reconciliadosServicioIds, reconciliadosVentaServicioIds });

		// Mapear a GastoPendiente
		const gastos = [
			...gastosDE.map((g: any) => ({
				tipo: "gastoDE" as const,
				referenciaId: g.gastosDEId,
				descripcion: g.descripcion || `Gasto DE #${g.gastosDEId.slice(0, 8)}`,
				monto: calculateOpenExpenseBalance(Number(g.monto || g.total || 0), g.reconciliaciones),
				periodo: g.periodo || undefined,
				detalles: {
					proveedor: g.proveedor || undefined,
					descripcionOriginal: g.descripcion || undefined,
					isPagado: g.isPagado || undefined,
				},
				createdAt: g.createdAt.toISOString(),
				updatedAt: g.updatedAt.toISOString(),
			})),
			...gastosCompra.map((g: any) => ({
				tipo: "compra" as const,
				referenciaId: g.gastoCompraId,
				descripcion: g.descripcion || `Compra #${g.gastoCompraId.slice(0, 8)}`,
				monto: calculateOpenExpenseBalance(
					totalFuncionalByPurchase.get(g.gastoCompraId) ?? 0,
					g.reconciliaciones,
				),
				periodo: g.periodo || undefined,
				detalles: {
					vendor: (g as any).vendor?.nombre || undefined,
					producto: (g as any).producto?.nombre || undefined,
					cantidad: g.cantidad || undefined,
					precioUnitario: g.precioUnitario || undefined,
					fechaCompra: g.fechaCompra?.toISOString() || undefined,
				},
				createdAt: g.createdAt.toISOString(),
				updatedAt: g.updatedAt.toISOString(),
			})),
			...pagosSalario.map((g: any) => ({
				tipo: "salario" as const,
				referenciaId: g.pgId,
				descripcion:
					`Salario de ${g.empleado?.nombre || ""} ${g.empleado?.apellido || ""}`.trim() ||
					`Pago #${g.pgId.slice(0, 8)}`,
				monto: calculateOpenExpenseBalance(getPayrollPaymentAmount({
					salario: Number(g.salario || 0),
					bonificaciones: Number(g.bonificaciones || 0),
					deducciones: Number(g.deducciones || 0),
					montoHorasExtras: Number(g.montoHorasExtras || 0),
				}), g.ReconciliacionGasto),
				periodo: g.periodo || undefined,
				detalles: {
					empleado: g.empleado
						? {
								nombre: g.empleado.nombre,
								apellido: g.empleado.apellido,
								cargo: g.empleado.cargo,
							}
						: undefined,
					salarioBases: g.salario || undefined,
					bonificaciones: g.bonificaciones || undefined,
					deducciones: g.deducciones || undefined,
					horasExtras: (g.horasExtrasHoras ?? g.horasExtras) || undefined,
					montoHorasExtras: g.montoHorasExtras || undefined,
				},
				createdAt: g.createdAt.toISOString(),
				updatedAt: g.updatedAt.toISOString(),
			})),
			...comprasServicioFiltradas.map((g: any) => ({
				tipo: "servicio" as const,
				referenciaId: g.compraServicioId,
				descripcion: `${g.servicio?.nombre || "Servicio"} - ${g.proveedor?.nombre || "Sin proveedor"}`,
				monto: calculateOpenExpenseBalanceFromAppliedAmount(
					totalFuncionalByService.get(g.compraServicioId) ?? 0,
					appliedByService.get(g.compraServicioId) ?? 0,
				),
				periodo: undefined,
				detalles: {
					servicio: g.servicio?.nombre || undefined,
					proveedorNombre: g.proveedor?.nombre || undefined,
					cantidad: g.cantidad || undefined,
					costoUnitario: g.costoUnitario || undefined,
					numeroFactura: g.numeroFactura || undefined,
				},
				createdAt:
					g.fechaServicio?.toISOString?.() ||
					g.createdAt?.toISOString?.() ||
					new Date().toISOString(),
				updatedAt: g.updatedAt?.toISOString?.() || new Date().toISOString(),
			})),
			...ventasServicioFiltradas.map((g: any) => ({
				tipo: "venta_servicio" as const,
				referenciaId: g.ventaServicioId,
				descripcion: `Costo: ${g.servicio?.nombre || "Servicio"} - ${g.cliente?.nombre || "Sin cliente"}`,
				monto: calculateOpenExpenseBalanceFromAppliedAmount(
					costoFuncionalBySaleService.get(g.ventaServicioId) ?? 0,
					appliedBySaleService.get(g.ventaServicioId) ?? 0,
				),
				periodo: g.createdAt?.toISOString?.()?.slice(0, 7) || undefined,
				detalles: {
					servicio: g.servicio?.nombre || undefined,
					clienteNombre: g.cliente?.nombre || undefined,
					cantidad: g.cantidad || undefined,
					costoUnitario: g.costo || undefined,
				},
				createdAt: g.createdAt?.toISOString?.() || new Date().toISOString(),
				updatedAt: g.updatedAt?.toISOString?.() || new Date().toISOString(),
			})),
		];

		// Ordenar por createdAt desc
		gastos.sort(
			(a, b) =>
				new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
		);

		const gastosPendientes = params.soloNoReconciliados
			? gastos.filter((gasto) => gasto.monto > 0.1)
			: gastos;
		const total = gastosPendientes.length;
		const paginated = gastosPendientes.slice((page - 1) * limit, page * limit);

		return {
			gastos: paginated,
			pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
		};
	},
);

export const getHistorialReconciliacionGastosAction = withAction(
	async (
		params: {
			fechaInicio?: string;
			fechaFin?: string;
			cuentaId?: string;
			tipoGasto?: string;
		} = {},
		user: AuthenticatedUser,
	) => {
		requireFeature(user, 'contabilidad', 'consultar historial de reconciliación de gastos');
		const tenantId = requireTenant(user);
		const where: any = { tenantId };
		if (params.cuentaId) where.cuentaId = params.cuentaId;
		if (params.tipoGasto) where.tipoGasto = params.tipoGasto;
		if (params.fechaInicio || params.fechaFin) {
			where.fechaReconciliacion = {};
			if (params.fechaInicio)
				where.fechaReconciliacion.gte = new Date(params.fechaInicio);
			if (params.fechaFin)
				where.fechaReconciliacion.lte = new Date(params.fechaFin);
		}
		const reconciliaciones = await prisma.reconciliacionGasto.findMany({
			where,
			orderBy: { fechaReconciliacion: "desc" },
			take: 100,
			include: {
				cuentaBancaria: { select: { nombreBanco: true } },
				tipoPago: { select: { nombre: true } },
			},
		});
		return {
			reconciliaciones: reconciliaciones.map((r) => ({
				...r,
				monto: Number(r.monto),
				tasaCambio: r.tasaCambio ? Number(r.tasaCambio) : null,
				montoConvertido: r.montoConvertido ? Number(r.montoConvertido) : null,
			})),
			estadisticas: {},
			pagination: {},
		};
	},
);

export const reconciliarGastoAction = withAction(
	withPeriodValidation(
		(input) => {
			if (input.fechaReconciliacion) return new Date(input.fechaReconciliacion);
			if (input.periodo && /^\d{4}-\d{2}$/.test(input.periodo)) {
				const [year, month] = input.periodo.split("-").map(Number);
				if (month >= 1 && month <= 12) return new Date(Date.UTC(year, month - 1, 1));
			}
			return new Date();
		},
		async (
			input: {
				gastosDEId?: string;
				gastoCompraId?: string;
				pgId?: string;
				compraServicioId?: string;
				ventaServicioId?: string;
				cuentaId: string;
				tipoPagoId: string;
				monto: number;
				moneda?: string;
				fechaReconciliacion?: string;
				periodo?: string;
				descripcion?: string;
				cuentaPorPagarId?: string;
				distribucion?: Array<{
					cuentaId: string;
					monto: number;
					tipoPagoId?: string;
					moneda?: string;
					numeroTransaccion?: string;
					observaciones?: string;
					tasaCambio?: number;
					porcentaje?: number;
				}>;
			},
			user: AuthenticatedUser,
		) => {
			requireFeature(user, 'contabilidad', 'reconciliar gastos');
			const tenantId = requireTenant(user);
			const fechaPago = input.fechaReconciliacion ??
				(input.periodo && /^\d{4}-\d{2}$/.test(input.periodo)
					? `${input.periodo}-01T00:00:00.000Z`
					: undefined);

			const referenciaId =
				input.gastosDEId ||
				input.pgId ||
				input.gastoCompraId ||
				input.compraServicioId ||
				input.ventaServicioId;
			if (!referenciaId)
				throw new Error("Se requiere referencia del gasto para pagar");
			const explicitSourceIds = [
				input.gastosDEId,
				input.pgId,
				input.gastoCompraId,
				input.compraServicioId,
				input.ventaServicioId,
			].filter(Boolean);
			if (
				explicitSourceIds.length > 1 ||
				(explicitSourceIds.length === 1 && (input as any).referenciaId && (input as any).referenciaId !== explicitSourceIds[0])
			) {
				throw new ActionError(
					"Debe proporcionar exactamente una referencia de gasto",
					"VALIDATION_ERROR",
				);
			}

			const esGastoDE = !!input.gastosDEId;
			const esVentaServicio = !!input.ventaServicioId;
			const esServicio = !!input.compraServicioId;
			const esSalario = !!input.pgId;
			const tipoGasto = esGastoDE
				? ("gastoDE" as const)
				: esVentaServicio
					? ("venta_servicio" as const)
					: esServicio
						? ("servicio" as const)
						: esSalario
							? ("salario" as const)
							: ("compra" as const);

			try {
				const result = await prisma.$transaction(async (tx) => {
					await guardAccountingWriteInTransaction({
						client: tx,
						tenantId,
						businessDate: fechaPago ? new Date(fechaPago) : new Date(),
						actorId: user.userId,
					});
					if (esServicio) {
						// Serialize against CompraServicio deletion so a late payment cannot
						// recreate reconciliation effects after the row is claimed.
						if (tx.$queryRaw) {
							await tx.$queryRaw`
								SELECT 1 FROM "CompraServicio"
								WHERE "compraServicioId" = ${referenciaId}
								  AND "tenantId" = ${tenantId}
								FOR UPDATE
							`;
						}
						const servicio = await tx.compraServicio?.findUnique({
							where: { compraServicioId: referenciaId },
							select: { compraServicioId: true, tenantId: true, estado: true },
						});
						if (!servicio || servicio.tenantId !== tenantId) {
							throw new ActionError('Servicio recibido no encontrado', 'NOT_FOUND');
						}
						if (servicio.estado === 'ELIMINANDO') {
							throw new ActionError(
								'El servicio recibido ya fue eliminado',
								'ALREADY_DELETED',
							);
						}
					}

					const distribucion =
						input.distribucion && input.distribucion.length > 0
							? input.distribucion.map((d) => ({
									cuentaId: d.cuentaId,
									monto: d.monto,
									porcentaje: d.porcentaje,
								}))
							: [{ cuentaId: input.cuentaId, monto: input.monto }];

					return applyPagoGastoWorkflow(tx as any, {
						tipoGasto,
						referenciaId,
						reconciliadoPor: user.userId,
						descripcion:
							input.descripcion ||
							`Pago ${tipoGasto} #${referenciaId.slice(-8)}`,
						monto: input.monto,
						moneda: input.moneda || "CUP",
						tenantId,
						tasaCambio: input.distribucion?.[0]?.tasaCambio,
						observaciones:
							input.distribucion?.[0]?.observaciones || input.descripcion,
						periodo: input.periodo,
						fechaPago,
						estado: "PAGADA",
						cuentaPorPagarId: input.cuentaPorPagarId,
						numeroTransaccion:
							input.distribucion?.[0]?.numeroTransaccion,
						pgId: input.pgId,
						gastosDEId: input.gastosDEId,
						gastoCompraId: input.gastoCompraId,
						tipoPagoId: input.tipoPagoId,
						distribucion,
					});
				});

				const auditReferenciaId =
					input.gastosDEId ||
					input.pgId ||
					input.gastoCompraId ||
					input.compraServicioId ||
					input.ventaServicioId;

				AuditLogService.log({
					accion: "CREATE",
					entidad: "RECONCILIACION",
					entidadId: (result as any)?.reconciliacionId || `GASTO-${auditReferenciaId}`,
					usuarioId: user.userId,
					detalles: {
						tipo: tipoGasto,
						referenciaId: auditReferenciaId,
						cuentaId: input.cuentaId,
						tipoPagoId: input.tipoPagoId,
						monto: input.monto,
						moneda: input.moneda || "CUP",
					},
				}).catch((err) => console.error("[AuditLog] Error logging reconciliacion gasto:", err));

				revalidatePath("/busy/contabilidad/reconciliacion");
				if (input.cuentaPorPagarId) {
					revalidatePath("/busy/contabilidad/cuentas-por-pagar");
				}
				return JSON.parse(JSON.stringify(result));
			} catch (error: unknown) {
				if (isGastoWorkflowError(error)) {
					throw new ActionError(error.message, error.code);
				}
				throw error;
			}
		},
	),
);
