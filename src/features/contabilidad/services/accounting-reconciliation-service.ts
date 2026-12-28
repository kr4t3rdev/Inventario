import { z } from 'zod';
import { createHash } from 'node:crypto';
import { exchangeRateProvider } from './exchange-rate-provider';
import { resolveAppliedReconciliationAmount } from '@/features/contabilidad/domain/applied-reconciliation-amount';
import { AuditLogService } from '@/lib/services/audit-log-service';
import { prisma } from '@/lib/prisma';
import { lockSaleMutation } from '@/features/ventas/services/sale-mutation-lock';
import { ActionError } from '@/lib/server-actions';
import type { AuthenticatedUser } from '@/lib/auth-middleware';
import { requireFeature, requirePermission, requireTenant } from '@/lib/services/tenant-scope';
import { Prisma } from '@/generated/prisma/client';
import { buildAppliedFxEvidence } from '@/features/contabilidad/domain/fx-evidence';
import { listPendingExpenseBalances } from './pending-expense-balances';
import { emitirEventoLiquidacion } from '@/features/contabilidad-formal/services/settlement-posting-service';
import { guardAccountingWriteInTransaction } from './period-close-write-guard';
import { acquireAccountingTenantLock } from './accounting-tenant-lock-service';

interface ServiceCollectionInput {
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
}

const serviceCollectionSchema = z.object({
  ventaServicioId: z.string().trim().min(1),
  distribuciones: z.array(z.object({
    cuentaId: z.string().trim().min(1),
    tipoPagoId: z.string().trim().min(1),
    monto: z.number().finite().positive(),
    moneda: z.string().trim().min(1).optional(),
    tasaCambio: z.number().finite().positive().optional(),
    observaciones: z.string().optional(),
  })).min(1),
  fechaReconciliacion: z.string().refine((value) =>
    value.trim().length > 0 && Number.isFinite(new Date(value).getTime()),
  ).optional(),
});

/**
 * @description Rechaza datos de cobro inválidos antes de adquirir locks o escribir saldos.
 * @param {unknown} input - Payload recibido desde web o integraciones.
 * @returns {void} Continúa solo si identificadores, importes y fecha son válidos.
 */
export function validateServiceCollectionInput(input: unknown): asserts input is ServiceCollectionInput {
  if (!serviceCollectionSchema.safeParse(input).success) {
    throw new ActionError('Datos de cobro de servicio inválidos', 'INVALID_INPUT');
  }
}

/**
 * @description Valida pertenencia tenant y cobro único bajo el lock del documento.
 * @param {Prisma.TransactionClient} tx - Transacción con locks contable y de documento adquiridos.
 * @param {string} tenantId - Tenant autenticado, nunca recibido desde el payload.
 * @param {ServiceCollectionInput} input - Cobro ya validado estructuralmente.
 * @returns Venta autorizada y configuración activa bloqueada.
 */
export async function assertServiceCollectionTargets(
  tx: Prisma.TransactionClient,
  tenantId: string,
  input: ServiceCollectionInput,
) {
  const sale = await tx.ventaServicios.findFirst({
    where: { ventaServicioId: input.ventaServicioId, tenantId },
    select: { total: true, moneda: true, reconciliado: true },
  });
  if (!sale) throw new ActionError('Servicio no encontrado', 'NOT_FOUND');
  const existing = await tx.reconciliacionServicio.findFirst({
    where: { ventaServicioId: input.ventaServicioId, tenantId },
    select: { reconciliacionId: true },
  });
  if (sale.reconciliado || existing) {
    throw new ActionError('El servicio ya está reconciliado', 'ALREADY_RECONCILED');
  }
  const accountIds = [...new Set(input.distribuciones.map((item) => item.cuentaId))].sort();
  const paymentIds = [...new Set(input.distribuciones.map((item) => item.tipoPagoId))].sort();
  for (const accountId of accountIds) {
    await tx.$queryRaw`SELECT 1 FROM "CuentaBancaria" WHERE "cuentaId" = ${accountId} AND "tenantId" = ${tenantId} FOR UPDATE`;
  }
  for (const paymentId of paymentIds) {
    await tx.$queryRaw`SELECT 1 FROM "TipoPago" WHERE "tipoId" = ${paymentId} AND "tenantId" = ${tenantId} FOR UPDATE`;
  }
  const [accounts, payments] = await Promise.all([
    tx.cuentaBancaria.findMany({ where: { tenantId, cuentaId: { in: accountIds }, isActive: true },
      select: { cuentaId: true, moneda: true, tipoCuenta: true } }),
    tx.tipoPago.findMany({ where: { tenantId, tipoId: { in: paymentIds }, isActive: true },
      select: { tipoId: true, cuentaDefecto: true, requiereCuenta: true } }),
  ]);
  if (accounts.length !== accountIds.length || payments.length !== paymentIds.length) {
    throw new ActionError('Cuenta bancaria o tipo de pago no encontrado o inactivo', 'NOT_FOUND');
  }
  const paymentsById = new Map(payments.map(p => [p.tipoId, p]));
  for (const dist of input.distribuciones) {
    const tipo = paymentsById.get(dist.tipoPagoId)!;
    if (tipo.requiereCuenta && tipo.cuentaDefecto && tipo.cuentaDefecto !== dist.cuentaId) {
      throw new ActionError('Cuenta incompatible con el tipo de pago', 'VALIDATION_ERROR');
    }
  }
  return { sale, accounts: new Map(accounts.map(account => [account.cuentaId, account])) };
}

/**
 * @description Construye los metadatos de conversión y la evidencia FX que se guardan junto a
 * una reconciliación. Para moneda extranjera exige tasa válida y fecha efectiva explícita;
 * nunca fabrica evidencia ausente.
 * @param {number} amount - Importe en la moneda de origen.
 * @param {string} currency - Moneda del importe.
 * @param {number | undefined} exchangeRate - Tasa aplicada hacia la moneda funcional.
 * @param {Date | null | undefined} effectiveAt - Fecha en que se aplicó la tasa informada.
 * @param {string | null | undefined} fxCatalogRateId - ID de la tasa usada, si está catalogada.
 * @param {string} functionalCurrency - Moneda funcional de destino.
 * @returns {{montoConvertido: number | null; tasaCambio: number | null; fxEvidence: object | null}} Metadatos y evidencia inmutable.
 */
export function buildPersistedAccountingAmount(
  amount: number,
  currency: string,
  exchangeRate?: number,
  effectiveAt?: Date | null,
  fxCatalogRateId?: string | null,
  functionalCurrency = 'CUP',
): {
  montoConvertido: number | null;
  tasaCambio: number | null;
  fxEvidence:
    | {
        functionalCurrency: string;
        rateEffectiveAt?: Date;
        fxProvenanceKind: string;
        fxProvenanceSource: string;
        fxCatalogRateId: null;
        fxEvidenceFingerprint: string;
        fxEvidenceVersion: number;
      }
    | null;
} {
  const source = 'accounting-reconciliation-service';
  const normalizedCurrency = currency.trim().toUpperCase();
  const normalizedFunctionalCurrency = functionalCurrency.trim().toUpperCase();

  if (normalizedCurrency === normalizedFunctionalCurrency) {
    const evidence = buildAppliedFxEvidence({
      originalAmount: amount,
      originalCurrency: currency,
      functionalCurrency: normalizedFunctionalCurrency,
      source,
    });
    return {
      montoConvertido: amount,
      tasaCambio: 1,
      fxEvidence: {
        functionalCurrency: evidence.functionalCurrency,
        fxProvenanceKind: evidence.fxProvenanceKind,
        fxProvenanceSource: evidence.fxProvenanceSource,
        fxCatalogRateId: evidence.fxCatalogRateId,
        fxEvidenceFingerprint: evidence.fxEvidenceFingerprint,
        fxEvidenceVersion: evidence.fxEvidenceVersion,
      } as any,
    };
  }

  if (exchangeRate == null || !Number.isFinite(exchangeRate) || exchangeRate <= 0) {
    return { montoConvertido: null, tasaCambio: null, fxEvidence: null };
  }

  if (effectiveAt == null || Number.isNaN(effectiveAt.getTime())) {
    return { montoConvertido: null, tasaCambio: null, fxEvidence: null };
  }

  try {
    const convertedAmount = new Prisma.Decimal(amount).mul(exchangeRate).toNumber();
    const evidence = buildAppliedFxEvidence({
      originalAmount: amount,
      originalCurrency: currency,
      functionalCurrency: normalizedFunctionalCurrency,
      exchangeRate,
      convertedAmount,
      rateEffectiveAt: effectiveAt,
      source,
      fxCatalogRateId: fxCatalogRateId ?? null,
    });
    return {
      montoConvertido: convertedAmount,
      tasaCambio: exchangeRate,
      fxEvidence: {
        functionalCurrency: evidence.functionalCurrency,
        rateEffectiveAt: new Date(effectiveAt.getTime()),
        fxProvenanceKind: evidence.fxProvenanceKind,
        fxProvenanceSource: evidence.fxProvenanceSource,
        fxCatalogRateId: evidence.fxCatalogRateId,
        fxEvidenceFingerprint: evidence.fxEvidenceFingerprint,
        fxEvidenceVersion: evidence.fxEvidenceVersion,
      } as any,
    };
  } catch {
    return { montoConvertido: null, tasaCambio: null, fxEvidence: null };
  }
}

export interface SaleReconciliationInput {
  ventaId: string;
  cuentaId: string;
  tipoPagoId: string;
  monto: number;
  moneda?: string;
  /** Currency of payment -> functional CUP. */
  tasaCambio?: number;
  /** Currency of payment -> destination bank currency. */
  tasaCambioCuenta?: number;
  fechaReconciliacion?: string;
  observaciones?: string;
  idempotencyKey: string;
}

export function validateSaleReconciliationInput(input: {
  ventaId?: unknown;
  cuentaId?: unknown;
  tipoPagoId?: unknown;
  monto?: unknown;
  idempotencyKey?: unknown;
  moneda?: unknown;
  tasaCambio?: unknown;
  tasaCambioCuenta?: unknown;
  fechaReconciliacion?: unknown;
  observaciones?: unknown;
}): asserts input is SaleReconciliationInput {
  if (
    typeof input.ventaId !== 'string' || input.ventaId.trim() === '' ||
    typeof input.cuentaId !== 'string' || input.cuentaId.trim() === '' ||
    typeof input.tipoPagoId !== 'string' || input.tipoPagoId.trim() === '' ||
    typeof input.monto !== 'number' || !Number.isFinite(input.monto) || input.monto <= 0 ||
    typeof input.idempotencyKey !== 'string' || !input.idempotencyKey.trim() ||
    input.idempotencyKey.length > 128 ||
    (input.moneda !== undefined && (typeof input.moneda !== 'string' || !input.moneda.trim())) ||
    [input.tasaCambio, input.tasaCambioCuenta].some(rate => rate !== undefined && (typeof rate !== 'number' || !Number.isFinite(rate) || rate <= 0)) ||
    (input.fechaReconciliacion !== undefined && typeof input.fechaReconciliacion !== 'string') ||
    (input.observaciones !== undefined && typeof input.observaciones !== 'string')
  ) {
    throw new ActionError('Datos de reconciliación inválidos', 'VALIDATION_ERROR');
  }
}

export function salePaymentPayloadHash(input: SaleReconciliationInput, currency: string): string {
  return createHash('sha256').update(JSON.stringify([
    'COBRO_VENTA', input.ventaId, input.cuentaId, input.tipoPagoId, input.monto, currency,
    input.tasaCambio ?? null, input.tasaCambioCuenta ?? null,
    input.fechaReconciliacion ?? null, input.observaciones ?? null,
  ])).digest('hex');
}

export function amountInBankCurrency(input: SaleReconciliationInput, paymentCurrency: string, bankCurrency: string) {
  const rate = paymentCurrency === bankCurrency ? 1
    : input.tasaCambioCuenta ?? (bankCurrency === 'CUP' ? input.tasaCambio : undefined);
  if (typeof rate !== 'number' || !Number.isFinite(rate) || rate <= 0) {
    throw new ActionError('Tasa de cambio hacia la cuenta requerida', 'VALIDATION_ERROR');
  }
  const amount = new Prisma.Decimal(input.monto).mul(rate).toDecimalPlaces(4);
  if (!amount.gt(0) || !Number.isFinite(amount.toNumber())) {
    throw new ActionError('Monto de cuenta inválido', 'VALIDATION_ERROR');
  }
  return amount;
}

/**
 * @description Toma el advisory lock transaccional del documento de una venta
 * de servicio. Lo deben tomar, dentro de su transacción, todo writer que
 * emite la factura de la venta (`facturarVentaServicioAction`) y todo writer
 * que cierra sus documentos al cobrar (`cerrarDocumentoServicio`): serializa
 * facturación vs cobro/anulación para que ninguna de las dos opere sobre un
 * estado obsoleto de la venta, la factura o la CxC.
 * @param {Pick<Prisma.TransactionClient, '$executeRaw'>} tx - Transacción del writer.
 * @param {string} ventaServicioId - Venta de servicio documento/cobro.
 * @returns {Promise<void>} El lock se mantiene hasta el fin de la transacción.
 */
export async function lockDocumentoServicio(
  tx: Pick<Prisma.TransactionClient, '$executeRaw'>,
  ventaServicioId: string,
): Promise<void> {
  const lockIdentity = JSON.stringify(['venta-servicio-doc', ventaServicioId]);
  await tx.$executeRaw`
    SELECT pg_advisory_xact_lock(hashtextextended(${lockIdentity}, 0))
  `;
}

/**
 * @description Cierra el ciclo del documento de una venta de servicio cobrada
 * (C-6): la Factura emitida y la CxC enlazada pasan a PAGADA. Condicional —
 * si no hay documento ni CxC, no toca nada. Las escrituras son claims
 * (`updateMany` filtrando por estado): si la factura o la CxC fue anulada
 * concurrentemente, la transacción no la resurrecta ni la sobre-escribe; si
 * ya estaba PAGADA, no hay nada que hacer. Debe llamarse dentro de la
 * transacción del writer de cobro (action web o servicio compartido móvil).
 * @param {Pick<Prisma.TransactionClient, 'factura' | 'cuentaPorCobrar' | '$executeRaw'>} tx - Transacción del writer.
 * @param {string} ventaServicioId - Venta de servicio cobrada.
 */
export async function cerrarDocumentoServicio(
  tx: Pick<Prisma.TransactionClient, 'factura' | 'cuentaPorCobrar' | '$executeRaw'>,
  ventaServicioId: string,
): Promise<void> {
  await lockDocumentoServicio(tx, ventaServicioId);
  const facturaServicio = await tx.factura.findFirst({
    where: { ventaServicioId, estado: 'PENDIENTE' },
    select: { idFactura: true },
  });
  if (facturaServicio) {
    // Claim de estado: solo cierra la factura que sigue pendiente; una
    // anulación o cobro concurrente gana y no se sobre-escribe.
    await tx.factura.updateMany({
      where: { idFactura: facturaServicio.idFactura, estado: 'PENDIENTE' },
      data: { estado: 'PAGADA' },
    });
  }
  const cxcServicio = await tx.cuentaPorCobrar.findFirst({
    where: { ventaServicioId, estado: { in: ['PENDIENTE', 'PARCIAL'] } },
    select: { id: true, montoDeuda: true },
  });
  if (cxcServicio) {
    // Claim de estado: solo cierra la deuda viva; una CxC anulada o pagada
    // concurrentemente no se resurrecta.
    await tx.cuentaPorCobrar.updateMany({
      where: { id: cxcServicio.id, estado: { in: ['PENDIENTE', 'PARCIAL'] } },
      data: { estado: 'PAGADA', montoPagado: cxcServicio.montoDeuda },
    });
  }
}

const RECONCILIATION_EVIDENCE_PAGE_SIZE = 500;

interface ReconciliationEvidenceRow {
	reconciliacionId: string;
	monto: unknown;
	montoConvertido: unknown;
	moneda: string | null;
	functionalCurrency: string | null;
	tasaCambio: unknown;
	rateEffectiveAt: Date | null;
	fxProvenanceKind: string | null;
	fxProvenanceSource: string | null;
	fxCatalogRateId: string | null;
	fxEvidenceFingerprint: string | null;
	fxEvidenceVersion: number | null;
}

export const appliedSaleReconciliationAmountSql = Prisma.sql`
      CASE
        WHEN rv."montoConvertido" IS NOT NULL
          AND rv."fxEvidenceVersion" = 1
          AND rv."fxEvidenceFingerprint" ~ '^[0-9a-f]{64}$'
          AND NULLIF(BTRIM(rv."fxProvenanceSource"), '') IS NOT NULL
          AND (
            (
              rv."moneda" IS NOT NULL
              AND rv."functionalCurrency" IS NOT NULL
              AND rv."moneda" = rv."functionalCurrency"
              AND rv."fxProvenanceKind" = 'SAME_CURRENCY'
              AND ABS(rv."montoConvertido" - rv."monto") <= 0.01
              AND (rv."tasaCambio" IS NULL OR rv."tasaCambio" = 1)
            )
            OR (
              rv."moneda" IS NOT NULL
              AND rv."functionalCurrency" IS NOT NULL
              AND rv."moneda" IS DISTINCT FROM rv."functionalCurrency"
              AND rv."fxProvenanceKind" = 'MANUAL_GOVERNED'
              AND rv."rateEffectiveAt" IS NOT NULL
              AND rv."tasaCambio" > 0
              AND ABS(rv."montoConvertido" - rv."monto" * rv."tasaCambio")
                <= GREATEST(0.01, ABS(rv."monto" * rv."tasaCambio") * 0.000001)
            )
          )
        THEN rv."montoConvertido"
        ELSE NULL
      END`;

export async function assertPendingSaleFxEvidence(tx: Pick<Prisma.TransactionClient, '$queryRaw'>, whereSql: Prisma.Sql) {
	let cursor: string | null = null;
	while (true) {
		const cursorSql: Prisma.Sql = cursor
			? Prisma.sql`AND rv."reconciliacionId" > ${cursor}`
			: Prisma.empty;
		const reconciliationEvidenceRows: ReconciliationEvidenceRow[] =
			await tx.$queryRaw<ReconciliationEvidenceRow[]>(Prisma.sql`
			SELECT rv."reconciliacionId", rv."monto", rv."montoConvertido",
				rv."moneda", rv."functionalCurrency", rv."tasaCambio",
				rv."rateEffectiveAt", rv."fxProvenanceKind", rv."fxProvenanceSource",
				rv."fxCatalogRateId", rv."fxEvidenceFingerprint", rv."fxEvidenceVersion"
			FROM "Venta" v
			JOIN "ReconciliacionVenta" rv
				ON rv."ventaId" = v."ventaId" AND rv."tenantId" = v."tenantId"
			${whereSql}
			${cursorSql}
			ORDER BY rv."reconciliacionId"
			LIMIT ${RECONCILIATION_EVIDENCE_PAGE_SIZE}
	`);
		if (reconciliationEvidenceRows.some(
			(row) => resolveAppliedReconciliationAmount(row) == null,
		)) {
			throw new ActionError(
				'No se puede calcular la conciliación: existe un pago sin evidencia FX verificable.',
				'FX_EVIDENCE_MISSING',
			);
		}
		if (reconciliationEvidenceRows.length < RECONCILIATION_EVIDENCE_PAGE_SIZE) break;
		cursor = reconciliationEvidenceRows.at(-1)!.reconciliacionId;
	}
}

/**
 * @description Shared service for accounting reconciliation flows used by web and mobile adapters.
 */
export const AccountingReconciliationService = {
  async listPendingSales(params: {
    tenantId: string;
    fechaInicio?: string | null;
    fechaFin?: string | null;
    puntoDeVentaId?: string | null;
    page?: number;
    limit?: number;
  }) {
    const page = params.page || 1;
    const limit = params.limit || 50;
    const skip = (page - 1) * limit;

    const whereParts: Prisma.Sql[] = [
      Prisma.sql`v."tenantId" = ${params.tenantId}`,
      Prisma.sql`v."deletedAt" IS NULL`,
      Prisma.sql`v."estado" IN ('ENTREGADA', 'FACTURADA')`,
    ];
    if (params.fechaInicio) {
      whereParts.push(Prisma.sql`v."createdAt" >= ${new Date(params.fechaInicio)}`);
    }
    if (params.fechaFin) {
      const fechaFinDate = new Date(params.fechaFin);
      fechaFinDate.setUTCHours(23, 59, 59, 999);
      whereParts.push(Prisma.sql`v."createdAt" <= ${fechaFinDate}`);
    }
    if (params.puntoDeVentaId) {
      whereParts.push(Prisma.sql`v."puntoDeVentaId" = ${params.puntoDeVentaId}`);
    }

    const whereSql =
      whereParts.length > 0
        ? Prisma.sql`WHERE ${Prisma.join(whereParts, ' AND ')}`
        : Prisma.sql``;

    const { pendingRows, totalRows } = await prisma.$transaction(async (tx) => {
      await assertPendingSaleFxEvidence(tx, whereSql);
      const pendingRows = await tx.$queryRaw<Array<{ ventaId: string; totalPagado: number }>>(Prisma.sql`
        SELECT v."ventaId",
          COALESCE(SUM(
            ${appliedSaleReconciliationAmountSql}
          ), 0)::double precision AS "totalPagado"
        FROM "Venta" v
        LEFT JOIN "ReconciliacionVenta" rv ON rv."ventaId" = v."ventaId" AND rv."tenantId" = v."tenantId"
        ${whereSql}
        GROUP BY v."ventaId", v."total", v."createdAt"
        HAVING (COALESCE(v."total", 0) - COALESCE(SUM(
          ${appliedSaleReconciliationAmountSql}
        ), 0)) > 0.1
        ORDER BY v."createdAt" DESC
        OFFSET ${skip} LIMIT ${limit}
      `);

      const totalRows = await tx.$queryRaw<Array<{ total: bigint }>>(Prisma.sql`
        SELECT COUNT(*)::bigint AS total FROM (
          SELECT v."ventaId"
          FROM "Venta" v
          LEFT JOIN "ReconciliacionVenta" rv ON rv."ventaId" = v."ventaId" AND rv."tenantId" = v."tenantId"
          ${whereSql}
          GROUP BY v."ventaId", v."total"
          HAVING (COALESCE(v."total", 0) - COALESCE(SUM(
            ${appliedSaleReconciliationAmountSql}
          ), 0)) > 0.1
        ) AS pendientes
      `);
      return { pendingRows, totalRows };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 30_000 });

    const total = Number(totalRows[0]?.total || 0);
    const ventaIds = pendingRows.map((r) => r.ventaId);

    if (ventaIds.length === 0) {
      return {
        ventas: [],
        pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
      };
    }

    const ventasRaw = await prisma.venta.findMany({
      where: { ventaId: { in: ventaIds }, tenantId: params.tenantId, deletedAt: null, estado: { in: ["ENTREGADA", "FACTURADA"] } },
      include: {
        cliente: { select: { nombre: true } },
        puntoDeVenta: { select: { nombre: true } },
      },
    });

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
      pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
    };
  },

  async getSalesHistory(params: {
    tenantId: string;
    fechaInicio?: string | null;
    fechaFin?: string | null;
    cuentaId?: string | null;
  }) {
    const where: Record<string, unknown> = { tenantId: params.tenantId };
    if (params.cuentaId) where.cuentaId = params.cuentaId;
    if (params.fechaInicio || params.fechaFin) {
      const fechaReconciliacion: Record<string, Date> = {};
      if (params.fechaInicio) fechaReconciliacion.gte = new Date(params.fechaInicio);
      if (params.fechaFin) fechaReconciliacion.lte = new Date(params.fechaFin);
      where.fechaReconciliacion = fechaReconciliacion;
    }

    const reconciliaciones = await prisma.reconciliacionVenta.findMany({
      where,
      orderBy: { fechaReconciliacion: 'desc' },
      take: 100,
      include: {
        venta: { select: { ventaId: true, total: true } },
        cuentaBancaria: { select: { nombreBanco: true } },
        tipoPago: { select: { nombre: true } },
      },
    });

    const porMoneda = await prisma.reconciliacionVenta.groupBy({
      by: ['moneda'],
      where,
      _sum: { monto: true },
    });
    const porTipoDePago = await prisma.reconciliacionVenta.groupBy({
      by: ['tipoPagoId'],
      where,
      _sum: { monto: true },
    });

    return {
      reconciliaciones: reconciliaciones.map((r) => ({
        ...r,
        monto: Number(r.monto),
        tasaCambio: r.tasaCambio ? Number(r.tasaCambio) : null,
        montoConvertido: r.montoConvertido ? Number(r.montoConvertido) : null,
        venta: r.venta ? { ...r.venta, total: Number(r.venta.total) } : undefined,
      })),
      estadisticas: {
        montoTotal: reconciliaciones.reduce((s, r) => s + Number(r.monto), 0),
        montoConvertidoTotal: reconciliaciones.reduce(
          (s, r) => s + Number(r.montoConvertido ?? 0),
          0,
        ),
        porMoneda,
        porTipoDePago,
      },
      pagination: {},
    };
  },

  async reconcileSale({ input, user, collection }: {
    input: SaleReconciliationInput;
    user: AuthenticatedUser;
    collection?: { id: string; saldo: number; medio: string };
  }) {
    requireFeature(user, "contabilidad", "reconciliar ventas");
    requirePermission(user, "financiero.conciliaciones.gestionar", "reconciliar ventas");
    const tenantId = requireTenant(user);
    validateSaleReconciliationInput(input);
    const currency = (input.moneda ?? 'CUP').trim().toUpperCase();
    const fechaReconciliacion = input.fechaReconciliacion ? new Date(input.fechaReconciliacion) : new Date();
    if (!currency || Number.isNaN(fechaReconciliacion.getTime())) {
      throw new ActionError('Moneda o fecha inválida', 'VALIDATION_ERROR');
    }
    let catalogRateId: string | null = null;
    if (currency !== 'CUP') {
      try {
        catalogRateId = (await exchangeRateProvider.getRateAsOf({
          sourceCurrency: currency, boundaryAt: fechaReconciliacion,
        }))?.tasaId ?? null;
      } catch { /* User-provided evidence remains valid without a catalog reference. */ }
    }
    const conversion = buildPersistedAccountingAmount(
      input.monto, currency, input.tasaCambio, fechaReconciliacion, catalogRateId,
    );
    if (conversion.montoConvertido == null || !conversion.fxEvidence ||
      !Number.isFinite(conversion.montoConvertido) || conversion.montoConvertido <= 0) {
      throw new ActionError('Tasa funcional válida requerida', 'VALIDATION_ERROR');
    }
    const applied = new Prisma.Decimal(input.monto).mul(conversion.tasaCambio ?? 1);
    const idempotencyKey = input.idempotencyKey.trim();
    const baseHash = salePaymentPayloadHash(input, currency);
    const idempotencyPayloadHash = collection
      ? createHash('sha256').update(JSON.stringify([
        baseHash, user.userId, collection.id, collection.saldo, collection.medio,
      ])).digest('hex') : baseHash;

    const { row, created } = await prisma.$transaction(async (tx) => {
      await lockSaleMutation(tx, tenantId, input.ventaId);
      const checkPeriod = () => guardAccountingWriteInTransaction({
        client: tx, tenantId, businessDate: fechaReconciliacion, actorId: user.userId,
      });
      // A receipt stays readable after period closure. Keep the same lock order as web writes.
      if (collection) await acquireAccountingTenantLock(tx, tenantId);
      else await checkPeriod();
      const existing = await tx.reconciliacionVenta.findUnique({
        where: { tenantId_idempotencyKey: { tenantId, idempotencyKey } },
      });
      if (existing) {
        if (existing.idempotencyPayloadHash !== idempotencyPayloadHash) {
          throw new ActionError('Clave de cobro reutilizada con otros datos', 'IDEMPOTENCIA_CONFLICTO');
        }
        return { row: existing, created: false };
      }
      if (collection) await checkPeriod();
      await tx.$queryRaw`
        SELECT "ventaId" FROM "Venta"
        WHERE "ventaId" = ${input.ventaId} AND "tenantId" = ${tenantId}
        FOR UPDATE
      `;
      const venta = await tx.venta.findUnique({
        where: { ventaId: input.ventaId },
        select: { tenantId: true, deletedAt: true, estado: true, total: true, factura: { select: { idFactura: true, tenantId: true, estado: true } } },
      });
      if (!venta || venta.tenantId !== tenantId) throw new ActionError('Venta no encontrada', 'NOT_FOUND');
      if (venta.deletedAt || !['ENTREGADA', 'FACTURADA'].includes(venta.estado)) {
        throw new ActionError('Solo se concilian ventas entregadas o facturadas', 'VALIDATION_ERROR');
      }
      if (venta.factura && (venta.factura.tenantId !== tenantId || venta.factura.estado === 'ANULADA')) {
        throw new ActionError('Factura inválida o anulada', 'VALIDATION_ERROR');
      }

      const cuentaPorCobrar = await tx.cuentaPorCobrar.findFirst({
        where: { OR: [{ facturaId: input.ventaId }, ...(venta.factura?.idFactura ? [{ facturaId: venta.factura.idFactura }] : [])], tenantId },
        select: { id: true, idCC: true, facturaId: true, montoDeuda: true, montoPagado: true, montoPagadoFuncional: true, estado: true, monedaOriginal: true },
      });
      if (collection && (!cuentaPorCobrar || cuentaPorCobrar.id !== collection.id ||
          !venta.factura || cuentaPorCobrar.facturaId !== venta.factura.idFactura ||
          !['PENDIENTE', 'VENCIDA'].includes(venta.factura.estado) ||
          !['PENDIENTE', 'PARCIAL'].includes(cuentaPorCobrar.estado) ||
          (cuentaPorCobrar.monedaOriginal ?? 'CUP') !== 'CUP' ||
          !cuentaPorCobrar.montoDeuda.minus(cuentaPorCobrar.montoPagado).eq(collection.saldo))) {
        throw new ActionError('Cambió el saldo. Revisa los cobros antes de continuar.', 'SALDO_CAMBIO');
      }
      if (cuentaPorCobrar?.estado === 'ANULADA') throw new ActionError('La venta ya está anulada', 'VALIDATION_ERROR');

      await tx.$queryRaw`
        SELECT 1 FROM "CuentaBancaria" WHERE "cuentaId" = ${input.cuentaId} AND "tenantId" = ${tenantId} FOR UPDATE
      `;
      await tx.$queryRaw`
        SELECT 1 FROM "TipoPago" WHERE "tipoId" = ${input.tipoPagoId} AND "tenantId" = ${tenantId} FOR UPDATE
      `;
      const cuentaBancaria = await tx.cuentaBancaria.findFirst({
        where: { cuentaId: input.cuentaId, tenantId },
        select: { cuentaId: true, isActive: true, tipoCuenta: true, moneda: true },
      });
      if (!cuentaBancaria?.isActive) throw new ActionError('Cuenta bancaria no encontrada o inactiva', 'NOT_FOUND');
      const tipoPago = await tx.tipoPago.findFirst({ where: { tipoId: input.tipoPagoId, tenantId },
        select: { tipoId: true, isActive: true, nombre: true, cuentaDefecto: true } });
      if (!tipoPago?.isActive) throw new ActionError('Tipo de pago no encontrado o inactivo', 'NOT_FOUND');
      if (collection && (tipoPago.cuentaDefecto !== input.cuentaId ||
          tipoPago.nombre.trim().toUpperCase() !== collection.medio ||
          cuentaBancaria.moneda !== 'CUP' || (collection.medio === 'EFECTIVO'
            ? cuentaBancaria.tipoCuenta !== 'EFECTIVO'
            : !['CORRIENTE', 'AHORROS'].includes(cuentaBancaria.tipoCuenta)))) {
        throw new ActionError('Revisa la cuenta y el medio de cobro.', 'VALIDATION_ERROR');
      }
      const bankCurrency = cuentaBancaria.moneda.trim().toUpperCase();
      const montoCuenta = amountInBankCurrency(input, currency, bankCurrency);

      const previous = await tx.reconciliacionVenta.findMany({
        where: { tenantId, OR: [{ ventaId: input.ventaId }, ...(cuentaPorCobrar ? [{ cuentaPorCobrarId: cuentaPorCobrar.id }] : [])] },
      });
      const previousTotal = previous.reduce((sum, rec) => {
        const sameCurrency = rec.moneda.trim().toUpperCase() === 'CUP';
        const amount = sameCurrency ? Number(rec.monto) : resolveAppliedReconciliationAmount(rec);
        if (amount == null || !Number.isFinite(amount) || amount < 0) {
          throw new ActionError('Cobros históricos sin evidencia funcional suficiente', 'VALIDATION_ERROR');
        }
        return sum.plus(sameCurrency ? rec.monto : rec.montoConvertido!);
      }, new Prisma.Decimal(0));
      const debt = new Prisma.Decimal(cuentaPorCobrar?.montoDeuda ?? venta.total ?? 0);
      if (cuentaPorCobrar && new Prisma.Decimal(cuentaPorCobrar.montoPagado).gt(previousTotal)) {
        throw new ActionError('Saldo previo requiere conciliación', 'VALIDATION_ERROR');
      }
      const totalPagado = previousTotal.plus(applied);
      if (totalPagado.gt(debt)) throw new ActionError('El monto excede el saldo pendiente', 'VALIDATION_ERROR');

      const saldoActualizado = await tx.cuentaBancaria.updateMany({
        where: { cuentaId: input.cuentaId, tenantId }, data: { saldo: { increment: montoCuenta.toNumber() } },
      });
      if (saldoActualizado.count !== 1) throw new ActionError('Cuenta bancaria no encontrada', 'NOT_FOUND');
      const reconciliacion = await tx.reconciliacionVenta.create({
        data: {
          ventaId: input.ventaId, cuentaId: input.cuentaId, tipoPagoId: input.tipoPagoId,
          monto: new Prisma.Decimal(input.monto), moneda: currency, montoCuenta, monedaCuenta: bankCurrency,
          montoConvertido: applied, tasaCambio: new Prisma.Decimal(conversion.tasaCambio ?? 1),
          efectosBancarios: [{ cuentaId: cuentaBancaria.cuentaId, moneda: bankCurrency, delta: montoCuenta.toString() }],
          ...(conversion.fxEvidence ?? {}), fechaReconciliacion,
          observaciones: input.observaciones, tenantId, reconciliadoPor: user.userId,
          idempotencyKey, idempotencyPayloadHash,
        },
      });
      await emitirEventoLiquidacion(tx, { tenantId, userId: user.userId }, {
        tipo: 'COBRO_CXC',
        reconciliacion: {
          reconciliacionId: reconciliacion.reconciliacionId, monto: reconciliacion.monto,
          moneda: reconciliacion.moneda, montoConvertido: reconciliacion.montoConvertido,
          functionalCurrency: reconciliacion.functionalCurrency, tasaCambio: reconciliacion.tasaCambio,
          fxEvidenceFingerprint: reconciliacion.fxEvidenceFingerprint, fechaReconciliacion: reconciliacion.fechaReconciliacion,
        },
        treasuryAccountType: cuentaBancaria.tipoCuenta, descripcion: input.observaciones ?? 'Cobro de venta',
      });
      if (cuentaPorCobrar) {
        const claimed = await tx.cuentaPorCobrar.updateMany({
          where: { id: cuentaPorCobrar.id, tenantId, estado: { not: 'ANULADA' },
            ...(collection && { montoDeuda: cuentaPorCobrar.montoDeuda,
              montoPagado: cuentaPorCobrar.montoPagado, estado: cuentaPorCobrar.estado }) },
          data: { estado: totalPagado.eq(debt) ? 'PAGADA' : 'PARCIAL', montoPagado: totalPagado,
            ...(cuentaPorCobrar.montoPagadoFuncional != null ? { montoPagadoFuncional: totalPagado } : {}) },
        });
        if (claimed.count !== 1) throw new ActionError('La cuenta por cobrar fue anulada o modificada', 'VALIDATION_ERROR');
        if (venta.factura && cuentaPorCobrar.facturaId === venta.factura.idFactura && totalPagado.eq(debt) &&
            venta.factura.estado !== 'PAGADA') {
          const invoiceClaim = await tx.factura.updateMany({
            where: { idFactura: venta.factura.idFactura, tenantId, ventaId: input.ventaId,
              estado: { in: ['PENDIENTE', 'VENCIDA'] } },
            data: { estado: 'PAGADA' },
          });
          if (invoiceClaim.count !== 1) throw new ActionError('La factura cambió durante el cobro', 'VALIDATION_ERROR');
        }
      }
      return { row: reconciliacion, created: true };
    });
    if (created) {
      AuditLogService.log({ accion: 'CREATE', entidad: 'RECONCILIACION', entidadId: row.reconciliacionId,
        usuarioId: user.userId, detalles: { tipo: 'VENTA', ventaId: input.ventaId, cuentaId: input.cuentaId,
          tipoPagoId: input.tipoPagoId, monto: input.monto, moneda: currency } })
        .catch((error) => console.error('[AuditLog] Error logging reconciliacion venta:', error));
    }
    return row;
  },

  async listPendingServices(params: {
    tenantId: string;
    fechaDesde?: string | null;
    fechaHasta?: string | null;
    page?: number;
    limit?: number;
  }) {
    const where: Record<string, unknown> = {
      tenantId: params.tenantId,
      reconciliado: null,
    };
    if (params.fechaDesde || params.fechaHasta) {
      const createdAt: Record<string, Date> = {};
      if (params.fechaDesde) createdAt.gte = new Date(params.fechaDesde);
      if (params.fechaHasta) createdAt.lte = new Date(params.fechaHasta);
      where.createdAt = createdAt;
    }
    const page = params.page || 1;
    const limit = params.limit || 50;

    const [ventaServicios, total] = await Promise.all([
      prisma.ventaServicios.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
        include: {
          cliente: { select: { nombre: true } },
          servicio: {
            select: { nombre: true, descripcion: true, precio: true, moneda: true },
          },
        },
      }),
      prisma.ventaServicios.count({ where }),
    ]);

    return {
      ventaServicios: ventaServicios.map((vs) => ({
        ...vs,
        servicio: vs.servicio ? { ...vs.servicio, precio: Number(vs.servicio.precio) } : undefined,
      })),
      pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
    };
  },

  async getServicesHistory(params: {
    tenantId: string;
    fechaDesde?: string | null;
    fechaHasta?: string | null;
    cuentaId?: string | null;
  }) {
    const where: Record<string, unknown> = { tenantId: params.tenantId };
    if (params.cuentaId) where.cuentaId = params.cuentaId;
    if (params.fechaDesde || params.fechaHasta) {
      const fechaReconciliacion: Record<string, Date> = {};
      if (params.fechaDesde) fechaReconciliacion.gte = new Date(params.fechaDesde);
      if (params.fechaHasta) fechaReconciliacion.lte = new Date(params.fechaHasta);
      where.fechaReconciliacion = fechaReconciliacion;
    }

    const reconciliaciones = await prisma.reconciliacionServicio.findMany({
      where,
      orderBy: { fechaReconciliacion: 'desc' },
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

  async reconcileService({
    input,
    user,
  }: {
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
    };
    user: AuthenticatedUser;
  }) {
    requireFeature(user, 'servicios', 'reconciliar servicios');
    requirePermission(user, 'financiero.conciliaciones.gestionar', 'reconciliar servicios');
    const tenantId = requireTenant(user);

    validateServiceCollectionInput(input);

    return prisma.$transaction(async (tx) => {
      const collectionDate = input.fechaReconciliacion
        ? new Date(input.fechaReconciliacion)
        : new Date();
      await guardAccountingWriteInTransaction({
        client: tx,
        tenantId,
        businessDate: collectionDate,
        actorId: user.userId,
      });
      // Orden común: tenant contable → documento → filas de venta y cobro.
      await lockDocumentoServicio(tx, input.ventaServicioId);
      const { sale, accounts } = await assertServiceCollectionTargets(tx, tenantId, input);
      const policy = await tx.tenantAccountingPolicy.findUnique({
        where: { tenantId }, select: { functionalCurrencyCode: true },
      });
      const funcional = policy?.functionalCurrencyCode.trim().toUpperCase() || 'CUP';
      const documental = sale.moneda.trim().toUpperCase();
      let totalAplicado = new Prisma.Decimal(0);
      const valorizadas = input.distribuciones.map(dist => {
        const moneda = (dist.moneda ?? 'CUP').trim().toUpperCase();
        const cuenta = accounts.get(dist.cuentaId)!;
        const monedaCuenta = cuenta.moneda.trim().toUpperCase();
        if (!documental || !monedaCuenta || (documental !== funcional && moneda !== documental)) {
          throw new ActionError('Moneda documental no convertible con la evidencia del cobro', 'VALIDATION_ERROR');
        }
        if (moneda === funcional && dist.tasaCambio != null && dist.tasaCambio !== 1) {
          throw new ActionError('Tasa contradictoria para moneda funcional', 'VALIDATION_ERROR');
        }
        // Se aplica la tasa declarada a la fecha de la operación; no se atribuye
        // un catálogo que no necesariamente coincide con la tasa aportada.
        const conversion = buildPersistedAccountingAmount(dist.monto, moneda, dist.tasaCambio, collectionDate, null, funcional);
        if (!conversion.fxEvidence || conversion.montoConvertido == null || conversion.montoConvertido <= 0
          || !Number.isFinite(conversion.montoConvertido)) {
          throw new ActionError('Tasa y evidencia funcional válidas requeridas', 'VALIDATION_ERROR');
        }
        const importe = new Prisma.Decimal(dist.monto);
        const funcionalAplicado = importe.mul(conversion.tasaCambio ?? 1);
        totalAplicado = totalAplicado.plus(documental === funcional ? funcionalAplicado : importe);
        if (monedaCuenta !== moneda && monedaCuenta !== funcional) {
          throw new ActionError('Falta evidencia de conversión a la moneda de la cuenta', 'VALIDATION_ERROR');
        }
        const importeCuenta = monedaCuenta === moneda ? importe : funcionalAplicado;
        if (!importeCuenta.gt(0) || !Number.isFinite(importeCuenta.toNumber())) {
          throw new ActionError('Importe de tesorería inválido', 'VALIDATION_ERROR');
        }
        return { dist, moneda, cuenta, monedaCuenta, importeCuenta, conversion };
      });
      if (!totalAplicado.eq(sale.total)) {
        throw new ActionError('El total distribuido debe coincidir exactamente con el precio en ' + documental, 'VALIDATION_ERROR');
      }

      for (const { dist, moneda, cuenta, monedaCuenta, importeCuenta, conversion } of valorizadas) {
        const cuentaTesoreria = await tx.cuentaBancaria.update({
          where: { cuentaId: cuenta.cuentaId, tenantId, isActive: true },
          data: { saldo: { increment: importeCuenta.toNumber() } },
          select: { cuentaId: true, moneda: true, tipoCuenta: true },
        });
        const reconciliacion = await tx.reconciliacionServicio.create({
          data: {
            ventaServicioId: input.ventaServicioId,
            cuentaId: dist.cuentaId,
            tipoPagoId: dist.tipoPagoId,
            monto: dist.monto,
            efectosBancarios: [{
              cuentaId: cuentaTesoreria.cuentaId,
              moneda: monedaCuenta,
              delta: importeCuenta.toString(),
            }],
            moneda,
            montoConvertido: conversion.montoConvertido,
            tasaCambio: conversion.tasaCambio,
            ...(conversion.fxEvidence ?? {}),
            fechaReconciliacion: collectionDate,
            observaciones: dist.observaciones,
            tenantId,
            reconciliadoPor: user.userId,
          },
        });

        await emitirEventoLiquidacion(
          tx,
          { tenantId, userId: user.userId },
          {
            tipo: 'COBRO_SERVICIO',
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
            treasuryAccountType: cuentaTesoreria.tipoCuenta,
            descripcion: dist.observaciones ?? 'Cobro de servicio',
          },
        );
      }

      await tx.ventaServicios.update({
        where: { ventaServicioId: input.ventaServicioId, tenantId },
        data: { reconciliado: true },
      });

      // C-6: el cobro cierra el ciclo del documento (Factura y CxC enlazadas).
      await cerrarDocumentoServicio(tx, input.ventaServicioId);

      return { reconciliado: true, distribuciones: input.distribuciones.length };
    });
  },

  async listPendingExpenses(params: Parameters<typeof listPendingExpenseBalances>[0]) {
    return listPendingExpenseBalances(params);
  },

  async getExpensesHistory(params: {
    tenantId: string;
    tipoGasto?: string | null;
    cuentaId?: string | null;
    fechaDesde?: string | null;
    fechaHasta?: string | null;
    periodo?: string | null;
    reconciliadoPor?: string | null;
    page?: number;
    limit?: number;
  }) {
    const whereClause: Prisma.ReconciliacionGastoWhereInput = { tenantId: params.tenantId };
    if (params.tipoGasto) whereClause.tipoGasto = params.tipoGasto;
    if (params.cuentaId) whereClause.cuentaId = params.cuentaId;
    if (params.periodo) whereClause.periodo = params.periodo;
    if (params.reconciliadoPor) whereClause.reconciliadoPor = params.reconciliadoPor;
    if (params.fechaDesde || params.fechaHasta) {
      whereClause.fechaReconciliacion = {};
      if (params.fechaDesde) whereClause.fechaReconciliacion.gte = new Date(params.fechaDesde);
      if (params.fechaHasta) whereClause.fechaReconciliacion.lte = new Date(params.fechaHasta);
    }

    const page = params.page || 1;
    const limit = params.limit || 50;
    const skip = (page - 1) * limit;

    const [reconciliaciones, total] = await Promise.all([
      prisma.reconciliacionGasto.findMany({
        where: whereClause,
        include: {
          cuentaBancaria: {
            select: {
              cuentaId: true,
              nombreBanco: true,
              numeroCuenta: true,
              tipoCuenta: true,
              moneda: true,
            },
          },
          tipoPago: {
            select: { tipoId: true, nombre: true, descripcion: true },
          },
          pagoSalario: {
            include: {
              empleado: {
                select: {
                  empleadoId: true,
                  nombre: true,
                  apellido: true,
                  cargo: true,
                },
              },
            },
          },
          gastoDE: {
            select: {
              gastosDEId: true,
              tipo: true,
              proveedor: true,
              monto: true,
              periodo: true,
            },
          },
          gastoCompra: {
            select: {
              gastoCompraId: true,
              cantidad: true,
              precioUnitario: true,
              total: true,
              fechaCompra: true,
              producto: { select: { nombre: true } },
              vendor: { select: { nombre: true } },
            },
          },
        },
        orderBy: { fechaReconciliacion: 'desc' },
        skip,
        take: limit,
      }),
      prisma.reconciliacionGasto.count({ where: whereClause }),
    ]);

    const estadisticas = await prisma.reconciliacionGasto.groupBy({
      by: ['tipoGasto', 'moneda'],
      where: whereClause,
      _sum: { monto: true, montoConvertido: true },
      _count: { reconciliacionId: true },
    });

    return {
      reconciliaciones: reconciliaciones.map((r) => ({
        ...r,
        monto: Number(r.monto),
        tasaCambio: r.tasaCambio ? Number(r.tasaCambio) : null,
        montoConvertido: r.montoConvertido ? Number(r.montoConvertido) : null,
      })),
      estadisticas,
      pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
    };
  },
};
