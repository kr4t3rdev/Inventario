import { NextRequest, NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import prisma from "@/lib/prisma";
import { z } from "zod";
import { createHash } from "node:crypto";
import { ActionError } from "@/lib/server-actions";
import { lockSaleMutation } from '@/features/ventas/services/sale-mutation-lock';
import { guardAccountingWriteInTransaction } from "@/features/contabilidad/services/period-close-write-guard";
import { amountInBankCurrency } from "@/features/contabilidad/services/accounting-reconciliation-service";
import { resolveAppliedReconciliationAmount } from "@/features/contabilidad/domain/applied-reconciliation-amount";
import { Prisma } from "@/generated/prisma/client";
import { authenticateUser } from "@/lib/auth-middleware";
import { AuditLogService } from "@/lib/services/audit-log-service";
import { hasFeature, hasPermission, requireTenant } from "@/lib/services/tenant-scope";
import {
	validarEscrituraPeriodo,
	extraerFechaDeBody,
} from "@/lib/services/validate-period-write";
import { buildAppliedFxEvidence } from "@/features/contabilidad/domain/fx-evidence";
import { emitirEventoLiquidacion } from "@/features/contabilidad-formal/services/settlement-posting-service";

// Schema para validar la reconciliación de ventas
const reconciliacionVentaSchema = z.object({
	ventaId: z.string().min(1, "ID de venta es requerido"),
	cuentaId: z.string().min(1, "ID de cuenta bancaria es requerido"),
	tipoPagoId: z.string().min(1, "Tipo de pago es requerido"),
	monto: z.number().positive("El monto debe ser positivo"),
	moneda: z.string().trim().min(1).transform(value => value.toUpperCase()).default("CUP"),
	tasaCambio: z.number().positive().optional(),
  tasaCambioCuenta: z.number().positive().optional(),
  tasaCambioOrigen: z.number().positive().optional(),
  idempotencyKey: z.string().trim().min(1).max(128),
  fechaReconciliacion: z.string().optional(),
	verificacionTransferenciaId: z.string().optional(),
	idTransferencia: z.string().optional(),
	observaciones: z.string().optional(),
});

/**
 * @description Convierte un monto de pago a CUP para control de sobrepago y CxC.
 * @param {number} monto - Monto original del pago.
 * @param {string} moneda - Moneda del monto.
 * @param {number | undefined} tasaCambio - Tasa opcional para conversión.
 * @returns {number} Monto normalizado en CUP.
 */
function normalizeMontoToCup(
	monto: number,
	moneda: string,
	tasaCambio?: number,
): number {
	if (moneda === "CUP") {
		return monto;
	}

	if (
		typeof tasaCambio === "number" &&
		Number.isFinite(tasaCambio) &&
		tasaCambio > 0
	) {
		return new Prisma.Decimal(monto).mul(tasaCambio).toNumber();
	}

	// Fallback para históricos sin tasa registrada
	return monto;
}

/**
 * @description Crea un error de validación con status HTTP para el flujo de reconciliación.
 * @param {number} status - Código HTTP a devolver.
 * @param {string} code - Código de negocio.
 * @param {string} message - Mensaje legible de error.
 * @returns {Error & { status: number; code: string }} Error enriquecido.
 */
function createReconciliacionError(
	status: number,
	code: string,
	message: string,
): Error & { status: number; code: string } {
	const error = new Error(message) as Error & { status: number; code: string };
	error.status = status;
	error.code = code;
	return error;
}

/**
 * @description Obtiene candidatos de número de factura válidos para fallback en CxC.
 * @param {string | null | undefined} ordenId - Identificador de orden/venta.
 * @param {string | null | undefined} numeroFactura - Número de factura asociado.
 * @returns {string[]} Números de factura únicos no vacíos.
 */
function getNumeroFacturaCandidates(
	ordenId?: string | null,
	numeroFactura?: string | null,
): string[] {
	return Array.from(
		new Set(
			[ordenId, numeroFactura]
				.map((value) => (typeof value === "string" ? value.trim() : ""))
				.filter((value): value is string => value.length > 0),
		),
	);
}

// GET - Obtener ventas pendientes de reconciliar
export async function GET(request: NextRequest) {
	try {
		const authResultUser = await authenticateUser(request);
		if ("status" in authResultUser) return authResultUser as Response;
		const user = authResultUser.user;
		const tenantId = requireTenant(user);
		if (!hasPermission(user, "financiero.contabilidad.acceder")) {
			return NextResponse.json(
				{ error: "No tienes permiso para acceder a contabilidad", code: "FORBIDDEN" },
				{ status: 403 },
			);
		}

		const { searchParams } = new URL(request.url);
		const fechaDesde =
			searchParams.get("fechaDesde") || searchParams.get("fechaInicio");
		const fechaHasta =
			searchParams.get("fechaHasta") || searchParams.get("fechaFin");
		const puntoDeVentaId = searchParams.get("puntoDeVentaId");
		const pageParam = parseInt(searchParams.get("page") || "1", 10);
		const limitParam = parseInt(searchParams.get("limit") || "50", 10);
		const page = Number.isFinite(pageParam) && pageParam > 0 ? pageParam : 1;
		const normalizedLimit =
			Number.isFinite(limitParam) && limitParam > 0 ? limitParam : 50;
		const limit = Math.min(200, normalizedLimit);
		const skip = (page - 1) * limit;

		const whereParts: Prisma.Sql[] = [
			Prisma.sql`v."tenantId" = ${tenantId}`,
			Prisma.sql`v."deletedAt" IS NULL AND v."estado" IN ('ENTREGADA', 'FACTURADA')`,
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
			Prisma.sql`EXISTS (
        SELECT 1 FROM "PuntoDeVenta" pv_scope
        WHERE pv_scope."pvId" = v."puntoDeVentaId"
          AND pv_scope."tenantId" = v."tenantId"
      )`,
			Prisma.sql`(
        v."productoId" IS NULL OR EXISTS (
          SELECT 1 FROM "Producto" producto_scope
          WHERE producto_scope."id" = v."productoId"
            AND producto_scope."tenantId" = v."tenantId"
        )
      )`,
			Prisma.sql`(
        v."empleadoId" IS NULL OR EXISTS (
          SELECT 1 FROM "Empleado" empleado_scope
          WHERE empleado_scope."empleadoId" = v."empleadoId"
            AND empleado_scope."tenantId" = v."tenantId"
        )
      )`,
			Prisma.sql`(
        v."clienteId" IS NULL OR EXISTS (
          SELECT 1 FROM "Cliente" cliente_scope
          WHERE cliente_scope."clienteId" = v."clienteId"
            AND cliente_scope."tenantId" = v."tenantId"
        )
      )`,
		];

		if (fechaDesde) {
			whereParts.push(Prisma.sql`v."createdAt" >= ${new Date(fechaDesde)}`);
		}

		if (fechaHasta) {
			const fechaHastaDate = new Date(fechaHasta);
			fechaHastaDate.setUTCHours(23, 59, 59, 999);
			whereParts.push(Prisma.sql`v."createdAt" <= ${fechaHastaDate}`);
		}

		if (puntoDeVentaId) {
			whereParts.push(Prisma.sql`v."puntoDeVentaId" = ${puntoDeVentaId}`);
		}

		const whereSql =
			whereParts.length > 0
				? Prisma.sql`WHERE ${Prisma.join(whereParts, " AND ")}`
				: Prisma.sql``;

		// Paginación en DB para evitar truncar resultados cuando hay muchos registros.
		const ventasPendientesRows = await prisma.$queryRaw<
			Array<{
				ventaId: string;
				totalPagado: number;
			}>
		>(Prisma.sql`
      SELECT
        v."ventaId",
        COALESCE(
          SUM(
            CASE
              WHEN rv."moneda" = 'CUP' THEN rv."monto"
              WHEN rv."tasaCambio" IS NOT NULL AND rv."tasaCambio" > 0
                THEN rv."monto" * rv."tasaCambio"
              ELSE rv."monto"
            END
          ),
          0
        )::double precision AS "totalPagado"
      FROM "Venta" v
      LEFT JOIN "ReconciliacionVenta" rv
        ON rv."ventaId" = v."ventaId"
        AND rv."tenantId" = v."tenantId"
      ${whereSql}
      GROUP BY v."ventaId", v."total", v."createdAt"
      HAVING (
        COALESCE(v."total", 0) - COALESCE(
          SUM(
            CASE
              WHEN rv."moneda" = 'CUP' THEN rv."monto"
              WHEN rv."tasaCambio" IS NOT NULL AND rv."tasaCambio" > 0
                THEN rv."monto" * rv."tasaCambio"
              ELSE rv."monto"
            END
          ),
          0
        )
      ) > 0.1
      ORDER BY v."createdAt" DESC
      OFFSET ${skip}
      LIMIT ${limit}
    `);

		const totalRows = await prisma.$queryRaw<
			Array<{ total: bigint }>
		>(Prisma.sql`
      SELECT COUNT(*)::bigint AS total
      FROM (
        SELECT v."ventaId"
        FROM "Venta" v
        LEFT JOIN "ReconciliacionVenta" rv
          ON rv."ventaId" = v."ventaId"
          AND rv."tenantId" = v."tenantId"
        ${whereSql}
        GROUP BY v."ventaId", v."total"
        HAVING (
          COALESCE(v."total", 0) - COALESCE(
            SUM(
              CASE
                WHEN rv."moneda" = 'CUP' THEN rv."monto"
                WHEN rv."tasaCambio" IS NOT NULL AND rv."tasaCambio" > 0
                  THEN rv."monto" * rv."tasaCambio"
                ELSE rv."monto"
              END
            ),
            0
          )
        ) > 0.1
      ) AS pendientes
    `);

		const total = Number(totalRows[0]?.total || 0);
		const ventaIds = ventasPendientesRows.map((row) => row.ventaId);

		if (ventaIds.length === 0) {
			return NextResponse.json({
				ventas: [],
				pagination: {
					page,
					limit,
					total,
					totalPages: Math.ceil(total / limit),
				},
			});
		}

		const ventasRaw = await prisma.venta.findMany({
			where: {
				tenantId,
        deletedAt: null,
        estado: { in: ['ENTREGADA', 'FACTURADA'] },
				ventaId: {
					in: ventaIds,
				},
				puntoDeVenta: { is: { tenantId } },
				AND: [
					{ OR: [{ productoId: null }, { producto: { is: { tenantId } } }] },
					{ OR: [{ empleadoId: null }, { empleado: { is: { tenantId } } }] },
					{ OR: [{ clienteId: null }, { cliente: { is: { tenantId } } }] },
				],
			},
			include: {
				producto: {
					select: {
						nombre: true,
						precioVenta: true,
					},
				},
				puntoDeVenta: {
					select: {
						nombre: true,
					},
				},
				empleado: {
					select: {
						nombre: true,
						apellido: true,
					},
				},
				cliente: {
					select: {
						nombre: true,
					},
				},
				reconciliaciones: {
					where: { tenantId },
					select: {
						monto: true,
					},
				},
			},
		});

		const pagosMap = new Map(
			ventasPendientesRows.map((row) => [
				row.ventaId,
				Number(row.totalPagado || 0),
			]),
		);
		const ventasMap = new Map(ventasRaw.map((venta) => [venta.ventaId, venta]));
		const ventasPaginadas = ventaIds
			.map((ventaId) => {
				const venta = ventasMap.get(ventaId);
				if (!venta) {
					return null;
				}

				const totalVenta = Number(venta.total || 0);
				const totalPagado = pagosMap.get(ventaId) || 0;
				const saldoPendiente = Math.max(0, totalVenta - totalPagado);

				return {
					...venta,
					saldoPendiente,
					totalPagado,
				};
			})
			.filter(Boolean);

		return NextResponse.json({
			ventas: ventasPaginadas,
			pagination: {
				page,
				limit,
				total,
				totalPages: Math.ceil(total / limit),
			},
		});
	} catch (error) {
		console.error("Error fetching pending sales:", error);
		return NextResponse.json(
			{ error: "Error interno del servidor", code: "INTERNAL_ERROR" },
			{ status: 500 },
		);
	}
}

// POST - Reconciliar venta con cuenta bancaria
export async function POST(request: NextRequest) {
	try {
		const authResultUser = await authenticateUser(request);
		if ("status" in authResultUser) return authResultUser as Response;
		const user = authResultUser.user;
		const tenantId = requireTenant(user);
		if (!hasPermission(user, "financiero.conciliaciones.gestionar") || !hasFeature(user, "contabilidad")) {
			return NextResponse.json(
				{ error: "No tienes permiso para acceder a contabilidad", code: "FORBIDDEN" },
				{ status: 403 },
			);
		}

		const body = await request.json();
		const validatedData = reconciliacionVentaSchema.parse(body);

		// Validar período contable antes de escribir
		const fechaOperacion = extraerFechaDeBody(body) ?? new Date();
		const validacionPeriodo = await validarEscrituraPeriodo({
			fecha: fechaOperacion,
			tenantId,
			tipoOperacion: "reconciliacion_ventas",
			actor: user.userId,
		});
		if (!validacionPeriodo.permitido) {
			return NextResponse.json(
				{
					error: validacionPeriodo.error?.message ?? "Período contable cerrado",
					code: validacionPeriodo.error?.code ?? "PERIODO_CERRADO",
				},
				{ status: 400 },
			);
		}

		const referenciaTransferenciaRaw =
			validatedData.verificacionTransferenciaId ||
			validatedData.idTransferencia;
		const referenciaTransferencia =
			referenciaTransferenciaRaw?.trim() || undefined;

		// Verificar que la venta existe
		const venta = await prisma.venta.findFirst({
			where: {
				ventaId: validatedData.ventaId,
				tenantId,
				AND: [
					{ OR: [{ productoId: null }, { producto: { is: { tenantId } } }] },
					{ puntoDeVenta: { is: { tenantId } } },
					{ OR: [{ empleadoId: null }, { empleado: { is: { tenantId } } }] },
					{ OR: [{ clienteId: null }, { cliente: { is: { tenantId } } }] },
					{ OR: [{ factura: null }, { factura: { is: { tenantId } } }] },
				],
			},
			include: {
				factura: true,
				cliente: true,
			},
		});

		if (!venta) {
			return NextResponse.json(
				{ error: "Venta no encontrada", code: "VENTA_NO_ENCONTRADA" },
				{ status: 404 },
			);
		}

		// Verificar que la cuenta bancaria existe y está activa
		const cuentaBancaria = await prisma.cuentaBancaria.findFirst({
			where: { cuentaId: validatedData.cuentaId, tenantId },
		});

		if (!cuentaBancaria || !cuentaBancaria.isActive) {
			return NextResponse.json(
				{
					error: "Cuenta bancaria no encontrada o inactiva",
					code: "CUENTA_NO_ENCONTRADA",
				},
				{ status: 404 },
			);
		}

		// Verificar que el tipo de pago existe y está activo
		const tipoPago = await prisma.tipoPago.findFirst({
			where: { tipoId: validatedData.tipoPagoId, tenantId },
		});

		if (!tipoPago || !tipoPago.isActive) {
			return NextResponse.json(
				{
					error: "Tipo de pago no encontrado o inactivo",
					code: "TIPO_PAGO_INACTIVO",
				},
				{ status: 404 },
			);
		}

    if (validatedData.moneda !== "CUP" && !validatedData.tasaCambio) {
      return NextResponse.json({ error: "Se requiere tasa hacia CUP.", code: "TASA_CAMBIO_REQUERIDA" }, { status: 400 });
    }
    const hash = createHash('sha256').update(JSON.stringify([
      'COBRO_VENTA_LEGACY', validatedData.ventaId, validatedData.cuentaId, validatedData.tipoPagoId,
      validatedData.monto, validatedData.moneda, validatedData.tasaCambio ?? null,
      validatedData.tasaCambioCuenta ?? null, validatedData.tasaCambioOrigen ?? null,
      referenciaTransferencia ?? null, validatedData.fechaReconciliacion ?? null, validatedData.observaciones ?? null,
    ])).digest('hex');
    let replayed = false;

		const tasaCambio = validatedData.tasaCambio
			? Number(validatedData.tasaCambio)
			: undefined;
		const montoBase = Number(validatedData.monto);

		// Monto aplicado a la venta en CUP para control de sobrepago/CxC
		const montoAplicadoVentaCUP = normalizeMontoToCup(
			montoBase,
			validatedData.moneda,
			tasaCambio,
		);

		// Evidencia FX del cobro: la exige el motor formal cuando la moneda de
		// la operacion difiere de la moneda funcional del tenant.
		let evidenciaFx: ReturnType<typeof buildAppliedFxEvidence> | null = null;
		{
			try {
				evidenciaFx = buildAppliedFxEvidence({
					originalAmount: montoBase,
					originalCurrency: validatedData.moneda,
					functionalCurrency: "CUP",
					exchangeRate: validatedData.moneda === "CUP" ? 1 : tasaCambio ?? null,
					convertedAmount: montoAplicadoVentaCUP,
					rateEffectiveAt: fechaOperacion,
					source: "api-reconciliacion-ventas",
				});
			} catch (error) {
				return NextResponse.json(
					{
						error:
							error instanceof Error
								? error.message
								: "No se pudo construir la evidencia de tipo de cambio",
						code: "EVIDENCIA_FX_INVALIDA",
					},
					{ status: 400 },
				);
			}
		}

		// Si el tipo de pago requiere cuenta, verificar cuenta defecto
		let cuentaOrigen = null;
		if (tipoPago.requiereCuenta && tipoPago.cuentaDefecto) {
			cuentaOrigen = await prisma.cuentaBancaria.findFirst({
				where: { cuentaId: tipoPago.cuentaDefecto, tenantId },
			});

			if (!cuentaOrigen || !cuentaOrigen.isActive) {
				return NextResponse.json(
					{
						error: "Cuenta bancaria de origen no encontrada o inactiva",
						code: "CUENTA_ORIGEN_INACTIVA",
					},
					{ status: 404 },
				);
			}
		}

		// Realizar la reconciliación en una transacción
		const result = await prisma.$transaction(
			async (tx: Prisma.TransactionClient) => {
        await lockSaleMutation(tx, tenantId, validatedData.ventaId);
        await guardAccountingWriteInTransaction({ client: tx, tenantId, businessDate: fechaOperacion, actorId: user.userId });
        const existing = await tx.reconciliacionVenta.findFirst({
          where: { tenantId, OR: [
            { idempotencyKey: validatedData.idempotencyKey },
            ...(referenciaTransferencia ? [{ ventaId: validatedData.ventaId, idTransferencia: referenciaTransferencia }] : []),
          ] },
						include: {
							venta: {
								include: {
									producto: true,
									puntoDeVenta: true,
									empleado: true,
									factura: true,
									cliente: true,
								},
							},
							cuentaBancaria: true,
							tipoPago: true,
						},
        });
        if (existing) {
          if (existing.idempotencyPayloadHash !== hash) {
            throw createReconciliacionError(409, "IDEMPOTENCIA_CONFLICTO", "Clave o referencia ya registrada con otros datos.");
          }
          replayed = true;
          return existing;
        }

				// Lock de filas críticas para evitar condiciones de carrera en sobrepago/saldos.
				await tx.$queryRaw`
        SELECT 1 FROM "Venta"
        WHERE "ventaId" = ${validatedData.ventaId}
          AND "tenantId" = ${tenantId}
        FOR UPDATE
      `;
        const currentSale = await tx.venta.findFirst({
          where: { ventaId: validatedData.ventaId, tenantId, deletedAt: null, estado: { in: ['ENTREGADA', 'FACTURADA'] } },
          select: { factura: { select: { idFactura: true, tenantId: true, estado: true } } },
        });
        if (!currentSale || (currentSale.factura && (currentSale.factura.tenantId !== tenantId || currentSale.factura.estado === 'ANULADA'))) {
          throw createReconciliacionError(400, "VALIDATION_ERROR", "Venta o factura no conciliable");
        }
				await tx.$queryRaw`
        SELECT 1 FROM "CuentaBancaria"
        WHERE "cuentaId" = ${validatedData.cuentaId}
          AND "tenantId" = ${tenantId}
        FOR UPDATE
      `;
				if (cuentaOrigen) {
					await tx.$queryRaw`
          SELECT 1 FROM "CuentaBancaria"
          WHERE "cuentaId" = ${cuentaOrigen.cuentaId}
            AND "tenantId" = ${tenantId}
          FOR UPDATE
        `;
				}

				const cuentaDestinoLocked = await tx.cuentaBancaria.findFirst({
					where: { cuentaId: validatedData.cuentaId, tenantId },
				});

				if (!cuentaDestinoLocked || !cuentaDestinoLocked.isActive) {
					throw createReconciliacionError(
						404,
						"CUENTA_NO_ENCONTRADA",
						"Cuenta bancaria no encontrada o inactiva",
					);
				}

				const montoDestino = amountInBankCurrency(validatedData, validatedData.moneda, cuentaDestinoLocked.moneda.trim().toUpperCase()).toNumber();

				let cuentaOrigenLocked: {
					cuentaId: string;
					saldo: number;
					moneda: string;
				} | null = null;
				if (cuentaOrigen) {
					cuentaOrigenLocked = await tx.cuentaBancaria.findFirst({
						where: { cuentaId: cuentaOrigen.cuentaId, tenantId },
						select: {
							cuentaId: true,
							saldo: true,
							moneda: true,
						},
					});

					if (!cuentaOrigenLocked) {
						throw createReconciliacionError(
							404,
							"CUENTA_ORIGEN_INACTIVA",
							"Cuenta bancaria de origen no encontrada o inactiva",
						);
					}

					const montoOrigen = amountInBankCurrency({ ...validatedData, tasaCambioCuenta: validatedData.tasaCambioOrigen }, validatedData.moneda, cuentaOrigenLocked.moneda.trim().toUpperCase()).toNumber();

					if (cuentaOrigenLocked.saldo < montoOrigen) {
						throw createReconciliacionError(
							400,
							"SALDO_INSUFICIENTE",
							"Saldo insuficiente en la cuenta de origen",
						);
					}
				}

				const reconciliacionesPrevias = await tx.reconciliacionVenta.findMany({
					where: { ventaId: validatedData.ventaId, tenantId },
        });
        const totalPagadoPrevio = reconciliacionesPrevias.reduce((sum, rec) => {
          const sameCurrency = rec.moneda.trim().toUpperCase() === 'CUP';
          const amount = sameCurrency ? Number(rec.monto) : resolveAppliedReconciliationAmount(rec);
          if (amount == null || !Number.isFinite(amount) || amount < 0) {
            throw createReconciliacionError(400, 'EVIDENCIA_FX_INVALIDA', 'Cobro histórico sin evidencia funcional.');
          }
          return sum.plus(sameCurrency ? rec.monto : rec.montoConvertido!);
        }, new Prisma.Decimal(0)).toNumber();

				const totalVenta = Number(venta.total || 0);
				const nuevoTotalPagado = new Prisma.Decimal(totalPagadoPrevio).plus(montoAplicadoVentaCUP).toNumber();
				if (new Prisma.Decimal(totalPagadoPrevio).plus(montoAplicadoVentaCUP).gt(totalVenta)) {
					throw createReconciliacionError(
						400,
						"MONTO_EXCEDIDO",
						`El monto excede el saldo pendiente. Total venta (CUP): ${totalVenta}, ` +
							`Pagado (CUP): ${totalPagadoPrevio.toFixed(2)}, ` +
							`Intento (CUP): ${montoAplicadoVentaCUP.toFixed(2)}`,
					);
				}

				const origenBancario = cuentaOrigenLocked?.cuentaId !== cuentaDestinoLocked.cuentaId
					? cuentaOrigenLocked
					: null;
				const saldoDecrementoOrigen = origenBancario
					? amountInBankCurrency({ ...validatedData, tasaCambioCuenta: validatedData.tasaCambioOrigen }, validatedData.moneda, origenBancario.moneda.trim().toUpperCase()).toNumber()
					: 0;
				const efectosBancarios = [
					{
						cuentaId: cuentaDestinoLocked.cuentaId,
						moneda: cuentaDestinoLocked.moneda,
						delta: String(montoDestino),
					},
					...(origenBancario ? [{
						cuentaId: origenBancario.cuentaId,
						moneda: origenBancario.moneda,
						delta: String(-saldoDecrementoOrigen),
					}] : []),
				];

				// Crear la reconciliación
				const reconciliacion = await tx.reconciliacionVenta.create({
					data: {
						tenantId: venta.tenantId,
						ventaId: validatedData.ventaId,
						cuentaId: validatedData.cuentaId,
						tipoPagoId: validatedData.tipoPagoId,
						monto: new Prisma.Decimal(validatedData.monto),
						moneda: validatedData.moneda,
						tasaCambio: validatedData.moneda === "CUP" ? 1 : validatedData.tasaCambio,
						montoConvertido: new Prisma.Decimal(montoAplicadoVentaCUP),
            montoCuenta: montoDestino,
            monedaCuenta: cuentaDestinoLocked.moneda.trim().toUpperCase(),
            idempotencyKey: validatedData.idempotencyKey,
            idempotencyPayloadHash: hash,
            fechaReconciliacion: fechaOperacion,
            efectosBancarios,
						...(evidenciaFx
							? {
									functionalCurrency: evidenciaFx.functionalCurrency,
									...(evidenciaFx.rateEffectiveAt ? { rateEffectiveAt: new Date(evidenciaFx.rateEffectiveAt) } : {}),
									fxProvenanceKind: evidenciaFx.fxProvenanceKind,
									fxProvenanceSource: evidenciaFx.fxProvenanceSource,
									fxCatalogRateId: evidenciaFx.fxCatalogRateId,
									fxEvidenceFingerprint: evidenciaFx.fxEvidenceFingerprint,
									fxEvidenceVersion: evidenciaFx.fxEvidenceVersion,
								}
							: {}),
						verificacionTransferenciaId: referenciaTransferencia,
						...(validatedData.observaciones != null && {
							observaciones: validatedData.observaciones,
						}),
						idTransferencia: referenciaTransferencia,
						reconciliadoPor: user.userId,
					},
					include: {
						venta: {
							include: {
								producto: true,
								puntoDeVenta: true,
								empleado: true,
								factura: true,
								cliente: true,
							},
						},
						cuentaBancaria: true,
						tipoPago: true,
					},
				});

				// Emisor formal no Cash (COBRO_CXC). El valor funcional explicito
				// utiliza el importe funcional CUP, separado de montoCuenta.
				await emitirEventoLiquidacion(
					tx,
					{ tenantId, userId: user.userId },
					{
						tipo: "COBRO_CXC",
						reconciliacion: {
							reconciliacionId: reconciliacion.reconciliacionId,
							monto: reconciliacion.monto,
							moneda: reconciliacion.moneda,
							montoConvertido: reconciliacion.montoConvertido,
							functionalCurrency: reconciliacion.functionalCurrency,
							tasaCambio: reconciliacion.tasaCambio,
							fxEvidenceFingerprint: reconciliacion.fxEvidenceFingerprint,
							fechaReconciliacion: reconciliacion.fechaReconciliacion,
						},
						functionalAmount: montoAplicadoVentaCUP,
						exchangeRate: tasaCambio ?? null,
						fxEvidenceFingerprint: evidenciaFx?.fxEvidenceFingerprint ?? null,
						treasuryAccountType: reconciliacion.cuentaBancaria?.tipoCuenta ?? null,
						descripcion: validatedData.observaciones ?? "Cobro de venta",
					},
				);

				// Actualizar el saldo de las cuentas bancarias
				const saldoIncrementoDestino = parseFloat(montoDestino.toString());

				if (origenBancario) {
					// Transferir: decrementar de cuenta origen e incrementar en cuenta destino
					const cuentaOrigenUpdate = await tx.cuentaBancaria.updateMany({
						where: { cuentaId: origenBancario.cuentaId, tenantId },
						data: {
							saldo: {
								decrement: saldoDecrementoOrigen,
							},
						},
					});
					if (cuentaOrigenUpdate.count !== 1) {
						throw createReconciliacionError(
							404,
							"CUENTA_ORIGEN_INACTIVA",
							"Cuenta bancaria de origen no encontrada o inactiva",
						);
					}

					const cuentaDestinoUpdate = await tx.cuentaBancaria.updateMany({
						where: { cuentaId: validatedData.cuentaId, tenantId },
						data: {
							saldo: {
								increment: saldoIncrementoDestino,
							},
						},
					});
					if (cuentaDestinoUpdate.count !== 1) {
						throw createReconciliacionError(
							404,
							"CUENTA_NO_ENCONTRADA",
							"Cuenta bancaria no encontrada o inactiva",
						);
					}
				} else {
					// Solo incrementar en la cuenta destino
					const cuentaDestinoUpdate = await tx.cuentaBancaria.updateMany({
						where: { cuentaId: validatedData.cuentaId, tenantId },
						data: {
							saldo: {
								increment: saldoIncrementoDestino,
							},
						},
					});
					if (cuentaDestinoUpdate.count !== 1) {
						throw createReconciliacionError(
							404,
							"CUENTA_NO_ENCONTRADA",
							"Cuenta bancaria no encontrada o inactiva",
						);
					}
				}

				// Registrar la transacción de moneda si hubo tasa de cambio
				if (validatedData.moneda !== "CUP" && validatedData.tasaCambio) {
					await tx.transaccionMoneda.create({
						data: {
							tenantId,
							tipoTransaccion: "venta",
							referenciaId: validatedData.ventaId,
							monedaId: validatedData.moneda,
							montoOriginal: validatedData.monto,
							tasaCambio: validatedData.tasaCambio,
							montoConvertido: montoAplicadoVentaCUP,
						},
					});
				}

				// --- Lógica de Cuentas por Cobrar ---
				const totalPagado = nuevoTotalPagado;
				const saldoRestante = Math.max(0, totalVenta - totalPagado);

				// Determinar estado
				let nuevoEstado: "PENDIENTE" | "PARCIAL" | "PAGADA" = "PENDIENTE";
				if (saldoRestante <= 0.01) {
					nuevoEstado = "PAGADA";
				} else if (totalPagado > 0) {
					nuevoEstado = "PARCIAL";
				}

				// Buscar si existe CuentaPorCobrar
				const ventaRec = venta;
				if (!ventaRec) {
					throw createReconciliacionError(
						500,
						"VENTA_NOT_FOUND",
						"Venta no encontrada tras reconciliación",
					);
				}
				const facturaId = ventaRec.factura?.idFactura;

				// Solo procedemos si hay cliente (requisito de CxC)
				if (ventaRec.clienteId) {
					let existingCxC = null;

					// 1) Prioridad a facturaId (clave única en CxC)
					if (facturaId) {
						existingCxC = await tx.cuentaPorCobrar.findFirst({
							where: { facturaId, tenantId },
						});
					}

					// 2) Fallback por número de factura solo si no existe por facturaId
					if (!existingCxC) {
						const numeroFacturaCandidates = getNumeroFacturaCandidates(
							ventaRec.ordenId,
							ventaRec.factura?.numeroFactura,
						);
						if (numeroFacturaCandidates.length > 0) {
							existingCxC = await tx.cuentaPorCobrar.findFirst({
								where: {
									tenantId,
									numeroFactura: {
										in: numeroFacturaCandidates,
									},
								},
								orderBy: {
									updatedAt: "desc",
								},
							});
						}
					}

					if (existingCxC) {
						// Actualizar existente
						if (existingCxC.estado === "ANULADA") {
							throw createReconciliacionError(409, "CXC_ANULADA", "La cuenta por cobrar está anulada");
						}
						const claimed = await tx.cuentaPorCobrar.updateMany({
							where: { id: existingCxC.id, tenantId, estado: { not: "ANULADA" } },
							data: {
								montoPagado: totalPagado,
								estado: nuevoEstado,
								// Actualizamos idTransferencia con el último pago para referencia rápida
								idTransferencia:
									referenciaTransferencia || existingCxC.idTransferencia,
							},
						});
						if (claimed.count !== 1) throw createReconciliacionError(409, "CXC_ANULADA", "La cuenta por cobrar cambió durante el cobro");
            if (currentSale.factura && existingCxC.facturaId === currentSale.factura.idFactura &&
                new Prisma.Decimal(totalPagado).eq(existingCxC.montoDeuda) && currentSale.factura.estado !== 'PAGADA') {
              const invoiceClaim = await tx.factura.updateMany({
                where: { idFactura: currentSale.factura.idFactura, tenantId, ventaId: validatedData.ventaId,
                  estado: { in: ['PENDIENTE', 'VENCIDA'] } },
                data: { estado: 'PAGADA' },
              });
              if (invoiceClaim.count !== 1) throw createReconciliacionError(409, "VALIDATION_ERROR", "La factura cambió durante el cobro");
            }
					} else if (saldoRestante > 0.01) {
						if (!hasFeature(user, "cuentas-cobrar")) {
							throw createReconciliacionError(
								403,
								"FEATURE_NOT_AVAILABLE",
								"El plan actual no permite crear nuevas cuentas por cobrar.",
							);
						}
						// Crear nueva CxC solo si hay deuda pendiente y no existe registro
						await tx.cuentaPorCobrar.create({
							data: {
								tenantId: venta.tenantId,
								clienteId: ventaRec.clienteId,
								facturaId: facturaId,
								numeroFactura:
									ventaRec.ordenId || ventaRec.factura?.numeroFactura, // Usar ordenId o factura
								montoDeuda: totalVenta,
								montoPagado: totalPagado,
								estado: nuevoEstado,
								idTransferencia: referenciaTransferencia,
							},
						});
					}
				}

				return reconciliacion;
			},
		);

		// Auditoría no bloqueante para no devolver error si el log falla.
		try {
			if (!replayed) await AuditLogService.log({
				accion: "CREATE",
				entidad: "RECONCILIACION",
				entidadId: result.reconciliacionId,
				usuarioId: user.userId,
				detalles: {
					tipo: "VENTA",
					ventaId: result.ventaId,
					cuenta: cuentaBancaria.nombreBanco,
					monto: result.monto,
					moneda: result.moneda,
					montoConvertido: result.montoConvertido,
					tipoPago: tipoPago.nombre,
				},
			});
		} catch (auditError) {
			console.error(
				"Error registrando auditoría de reconciliación de venta:",
				auditError,
			);
		}

		// Invalidar caché de Next.js para que RSC y Server Actions vean datos frescos
		revalidatePath("/busy/contabilidad/reconciliacion");
		revalidatePath("/busy/contabilidad/cuentas-por-cobrar");

		return NextResponse.json(
			{
				message: "Venta reconciliada exitosamente",
				reconciliacion: result,
			},
			{ status: 201 },
		);
	} catch (error) {
		if (error instanceof z.ZodError) {
			return NextResponse.json(
				{ error: "Datos de entrada inválidos", details: error.issues },
				{ status: 400 },
			);
		}

		if (error instanceof ActionError) {
      return NextResponse.json({ error:error.message, code:error.code }, { status:error.code === "IDEMPOTENCIA_CONFLICTO" ? 409 : 400 });
    }

		const maybeValidationError = error as Error & {
			status?: number;
			code?: string;
		};
		if (maybeValidationError.status && maybeValidationError.code) {
			return NextResponse.json(
				{
					error: maybeValidationError.message,
					code: maybeValidationError.code,
				},
				{ status: maybeValidationError.status },
			);
		}

		console.error("Error reconciling sale:", error);
		return NextResponse.json(
			{ error: "Error interno del servidor", code: "INTERNAL_ERROR" },
			{ status: 500 },
		);
	}
}
