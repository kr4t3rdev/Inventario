/**
 * @description Server Actions para gestión de períodos contables.
 *
 * Proporciona queries y mutations para apertura, cierre, reapertura
 * y aprobación de períodos contables. Usa el patrón withAction + requireTenant
 * para autenticación y aislamiento multi-tenant.
 *
 * @module actions-periodos
 */

"use server";

import { z } from "zod";
import { initialBankDraftSchema } from "@/features/contabilidad/services/initial-bank-draft";
import { reconcileInitialBankBalances } from "@/features/contabilidad/services/initial-bank-reconciliation";
import { revalidatePath } from "next/cache";
import { withAction, ActionError } from "@/lib/server-actions";
import { hasPermission, requireFeature, requirePermission, requireTenant } from "@/lib/services/tenant-scope";
import type { AuthenticatedUser } from "@/lib/auth-middleware";
import { PeriodoContableService } from "@/lib/services/periodo-contable-service";
import { AperturaPeriodoService } from "@/lib/services/apertura-periodo-service";
import { AuditLogService } from "@/lib/services/audit-log-service";
import { invalidateCache } from "@/lib/services/periodo-contable-guard";
import {
	TipoPeriodo,
	EstadoPeriodo,
	CategoriaPeriodo,
	ModoContable,
	WRITABLE_STATES,
} from "@/lib/services/periodo-contable-types";
import { getAccountingYear } from "@/lib/services/fecha-operacion-registry";
import { isTenantAdminRole } from "@/lib/auth/roles";
import { prisma } from "@/lib/prisma";
import { Prisma, type Prisma as PrismaTypes } from "@/generated/prisma/client";
import { getCurrentBalance } from "@/features/contabilidad/services/current-balance-service";
import { getReconciledResultForYear } from "@/features/contabilidad/services/reconciled-result-service";
import {
	captureFinancialAuxiliaryCheckpoint,
	collectFinancialAuxiliaryEvidence,
	type FinancialAuxiliaryCheckpointPayload,
	} from "@/features/contabilidad/services/financial-auxiliary-checkpoint-service";
import { getExclusivePeriodCutoff } from "@/features/contabilidad/services/exclusive-period-cutoff";
import {
	acquireAccountingTenantLock,
	tryAcquireAccountingOpeningLock,
} from "@/features/contabilidad/services/accounting-tenant-lock-service";
import {
	approveFinancialSnapshotV3,
	captureFinancialSnapshotV3,
} from "@/features/contabilidad/services/financial-snapshot-v3-service";
import { hashImmutableFinancialEvidence } from "@/features/contabilidad/services/immutable-financial-evidence";
import { buildAppliedFxEvidence, verifyAppliedFxEvidence } from "@/features/contabilidad/domain/fx-evidence";
import { resolveAppliedReconciliationAmount } from "@/features/contabilidad/domain/applied-reconciliation-amount";
import {
  getPeriodCloseReconciliationsAtCutoff,
	isPermittedOpenDebtForClose,
	isReconciledAmountComplete,
} from "@/features/contabilidad/services/period-close-reconciliation-guard";
import { exchangeRateProvider } from "@/features/contabilidad/services/exchange-rate-provider";
import { insertarAsientoConNumeracion } from "@/features/contabilidad-formal/services/posting-engine";
import { generarAsientoCierre } from "@/features/contabilidad-formal/services/cierre-formal-service";
import { isFinancialV3CaptureEnabled } from "@/features/contabilidad/config/financial-v3-capture";
import { getRequiredTenantAccountingPolicy } from "@/features/contabilidad/services/tenant-accounting-policy-service";
import {
	obtenerBalanceConVariacion,
	obtenerVentasVsReconciliado,
	obtenerResumenDiario,
	obtenerOperacionesPeriodo,
} from "@/features/contabilidad/cuadre-queries";

// ── Period Lock Check (para bloqueos visuales en UI) ─────────────────────


function requirePeriodManagementAccess(user: AuthenticatedUser, action: string): void {
  requireFeature(user, 'contabilidad', action);
  requirePermission(user, 'financiero.contabilidad.acceder', action);
}
 


const checkLockSchema = z.object({
	fecha: z.string().min(1, "Fecha requerida"),
});

/**
 * @description Verifica si una fecha (ISO string) está bloqueada por un período contable cerrado.
 * Útil para bloqueos visuales en formularios client-side.
 *
 * @param {Object} params - { fecha: string } — fecha ISO o "YYYY-MM".
 * @param {AuthenticatedUser} user - Usuario autenticado (inyectado por withAction).
 * @returns {Promise<{ isLocked: boolean; message: string | null; periodo: { nombre: string; estado: string } | null }>}
 */
export const checkPeriodLockAction = withAction(
	async (params: z.infer<typeof checkLockSchema>, user: AuthenticatedUser) => {
		const parsed = checkLockSchema.parse(params);
		const tenantId = requireTenant(user);

		// Si es formato YYYY-MM, usar el primer día del mes
		const fecha = /^\d{4}-\d{2}$/.test(parsed.fecha)
			? new Date(`${parsed.fecha}-01`)
			: new Date(parsed.fecha);

		const result = await PeriodoContableService.validarEscritura(
			fecha,
			tenantId,
		);

		if (!result.permitido && result.periodo) {
			return {
				isLocked: true,
				periodo: {
					nombre: result.periodo.label,
					estado: result.periodo.estado,
				},
				message: `El período ${result.periodo.label} está en estado ${result.periodo.estado === "CERRADO" ? "Cerrado" : result.periodo.estado === "APROBADO" ? "Aprobado" : result.periodo.estado}. No permite escrituras.`,
			};
		}

		return { isLocked: false, message: null, periodo: null };
	},
);

// ── Schemas de validación ─────────────────────────────────────────────────

/**
 * Schema para abrir un nuevo período contable.
 * Valida tipo, fechas ISO y observaciones opcionales.
 */
const abrirPeriodoSchema = z.object({
	tipo: z.enum(["DIARIO", "MENSUAL", "TRIMESTRAL", "SEMESTRAL", "ANUAL"]),
	periodoAnteriorId: z.string().trim().min(1).optional(),
	fechaInicio: z
		.string()
		.datetime({ message: "La fecha de inicio debe ser una fecha válida" }),
	fechaFin: z
		.string()
		.datetime({ message: "La fecha de fin debe ser una fecha válida" }),
	observaciones: z.string().max(500).optional(),
	categoria: z.enum(["ORDINARIO", "EXTRAORDINARIO", "RECTIFICATIVO"]).optional(),
	modoContable: z.nativeEnum(ModoContable).optional(),
});

const manualOpeningLineFields = {
	cuentaCodigo: z.string().trim().min(1).max(32),
	moneda: z.string().trim().regex(/^[A-Z]{3,8}$/),
	debito: z.string().regex(/^\d+(\.\d{1,4})?$/),
	credito: z.string().regex(/^\d+(\.\d{1,4})?$/),
	lineId: z.string().min(1).optional(),
	fxEvidenceId: z.string().trim().min(1).optional(),
};
const validateManualOpeningLine = (line: { debito: string; credito: string }, ctx: z.RefinementCtx) => {
	if ((Number(line.debito) > 0) === (Number(line.credito) > 0)) {
		ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Indique débito o crédito, no ambos" });
	}
};
const manualOpeningLineSchema = z.object(manualOpeningLineFields).superRefine(validateManualOpeningLine);

const manualOpeningLineInputSchema = z.object({
	cuentaCodigo: manualOpeningLineFields.cuentaCodigo,
	moneda: manualOpeningLineFields.moneda,
	debito: manualOpeningLineFields.debito,
	credito: manualOpeningLineFields.credito,
}).strict().superRefine(validateManualOpeningLine);

const solicitudAperturaSchema = abrirPeriodoSchema.extend({
	idempotencyKey: z.string().trim().min(1).max(64),
	lineas: z.array(manualOpeningLineInputSchema).min(2).max(500),
	cuentasBancarias: z.unknown().transform((value) => initialBankDraftSchema.parse({ cuentas: value }).cuentas).optional(),
});

const solicitudIdSchema = z.object({ solicitudId: z.string().min(1) });

/** @description Lista solicitudes persistidas para el responsable contable. */
export const listarSolicitudesAperturaManualAction = withAction(
	async (_input: Record<string, never> = {}, user: AuthenticatedUser) => {
		const tenantId = requireTenant(user);
		requireFeature(user, "contabilidad", "consultar solicitudes de apertura manual");
		const canReviewAll = hasPermission(user, "financiero.apertura.aprobar");
		const solicitudes = await prisma.aperturaPeriodoSolicitud.findMany({
			where: {
				tenantId,
				...(!canReviewAll ? { solicitadaPor: user.userId } : {}),
				estado: { in: ["PENDIENTE", "APROBADA"] },
			},
			orderBy: { createdAt: "desc" },
			take: 50,
			select: {
				solicitudId: true,
				tipo: true,
				fechaInicio: true,
				fechaFin: true,
				functionalCurrencyCode: true,
				estado: true,
				solicitadaPor: true,
				aprobadaPor: true,
				createdAt: true,
			},
		});
		return { solicitudes };
	},
);

/** @description Lee el detalle persistido de una solicitud aprobable del tenant. */
export const obtenerSolicitudAperturaManualAction = withAction(
	async (input: z.infer<typeof solicitudIdSchema>, user: AuthenticatedUser) => {
		const tenantId = requireTenant(user);
		requireFeature(user, "contabilidad", "revisar solicitud de apertura manual");
		const { solicitudId } = solicitudIdSchema.parse(input);
		return prisma.$transaction(async (tx) => {
		const solicitud = await tx.aperturaPeriodoSolicitud.findFirst({
			where: { solicitudId, tenantId, estado: { in: ["PENDIENTE", "APROBADA"] } },
			select: {
				solicitudId: true,
				tipo: true,
				fechaInicio: true,
				fechaFin: true,
				observaciones: true,
				categoria: true,
				modoContable: true,
				functionalCurrencyCode: true,
				lineas: true,
				cuentasBancarias: true,
				estado: true,
				solicitadaPor: true,
				aprobadaPor: true,
				aprobadaAt: true,
				hashAprobacion: true,
				createdAt: true,
				tenantId: true,
			},
		});
		if (!solicitud) throw new ActionError("Solicitud no encontrada", "NOT_FOUND");
		if (!hasPermission(user, "financiero.apertura.aprobar") && solicitud.solicitadaPor !== user.userId) {
			throw new ActionError("Solicitud no encontrada", "NOT_FOUND");
		}
		const policy = await getRequiredTenantAccountingPolicy(tenantId, tx);
		if (policy.functionalCurrencyCode !== solicitud.functionalCurrencyCode) {
			throw new ActionError("La moneda funcional cambió; revise la solicitud", "APERTURA_SALDOS_NO_VERIFICABLES");
		}
		const lines = z.array(manualOpeningLineSchema).parse(solicitud.lineas);
		const verification = await verifyManualOpening(
			tx, tenantId, policy.functionalCurrencyCode, solicitud.solicitudId, solicitud.fechaInicio, lines,
		);
		await validateOpeningBanks(tx, tenantId, user, policy.functionalCurrencyCode, solicitud.cuentasBancarias, verification.valuedLines);
		const previewHash = hashImmutableFinancialEvidence({
			solicitudId, tenantId, functionalCurrencyCode: policy.functionalCurrencyCode,
			fechaInicio: solicitud.fechaInicio.toISOString(), fechaFin: solicitud.fechaFin.toISOString(),
			tipo: solicitud.tipo, categoria: solicitud.categoria, modoContable: solicitud.modoContable,
			observaciones: solicitud.observaciones, lineas: solicitud.lineas,
			...(solicitud.cuentasBancarias ? { cuentasBancarias: solicitud.cuentasBancarias } : {}),
			fxFingerprints: verification.fingerprints, lineasValuadas: verification.valuedLines,
		});
		if (solicitud.estado === "APROBADA") {
			const approvedHash = hashImmutableFinancialEvidence({
				solicitudId, tenantId, solicitedBy: solicitud.solicitadaPor,
				approvedBy: solicitud.aprobadaPor, approvedAt: solicitud.aprobadaAt?.toISOString(),
				functionalCurrencyCode: policy.functionalCurrencyCode,
				fechaInicio: solicitud.fechaInicio.toISOString(), fechaFin: solicitud.fechaFin.toISOString(),
				tipo: solicitud.tipo, categoria: solicitud.categoria, modoContable: solicitud.modoContable,
				observaciones: solicitud.observaciones, lineas: solicitud.lineas,
				...(solicitud.cuentasBancarias ? { cuentasBancarias: solicitud.cuentasBancarias } : {}),
				fxFingerprints: verification.fingerprints, lineasValuadas: verification.valuedLines,
			});
			if (!solicitud.hashAprobacion || approvedHash !== solicitud.hashAprobacion) {
				throw new ActionError("La evidencia aprobada ya no se puede verificar", "APERTURA_SALDOS_NO_VERIFICABLES");
			}
		}
		return { solicitud: { ...solicitud, lineasValuadas: verification.valuedLines, previewHash } };
		}, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
	},
);

async function verifyManualOpening(
	db: PrismaTypes.TransactionClient | typeof prisma,
	tenantId: string,
	functionalCurrencyCode: string,
	solicitudId: string,
	fechaInicio: Date,
	lineas: z.infer<typeof manualOpeningLineSchema>[],
) {
	const accounts = await db.cuentaContable.findMany({
		where: { tenantId, codigo: { in: lineas.map((line) => line.cuentaCodigo) }, activa: true, aceptaMovimiento: true },
		select: { cuentaContableId: true, codigo: true },
	});
	if (new Set(accounts.map((account) => account.codigo)).size !== new Set(lineas.map((line) => line.cuentaCodigo)).size) {
		throw new ActionError("Una o más cuentas no existen, no pertenecen a la empresa o no aceptan movimientos", "APERTURA_SALDOS_NO_VERIFICABLES");
	}
	let debitos = new Prisma.Decimal(0);
	let creditos = new Prisma.Decimal(0);
	const valuedLines: Array<{
		cuentaCodigo: string; cuentaContableId: string; moneda: string; debito: string; credito: string;
		debitoFuncional: string; creditoFuncional: string; tasaCambio: string | null;
		fxEvidenceId: string | null; fxEvidenceFingerprint: string | null;
		monedaFuncional: string; fxEvidence: null | {
			sourceType: string; sourceId: string; originalAmount: string; originalCurrency: string;
			functionalAmount: string; functionalCurrency: string; rateEffectiveAt: string;
			cutoffAt: string; provenance: string; source: string; fxCatalogRateId: string | null;
			evidenceFingerprint: string; evidenceVersion: number;
		};
	}> = [];
	const accountByCode = new Map(accounts.map((account) => [account.codigo, account.cuentaContableId]));
	const usedFxEvidenceIds = new Set<string>();
	for (const line of lineas) {
		const debit = new Prisma.Decimal(line.debito);
		const credit = new Prisma.Decimal(line.credito);
		if (line.moneda === functionalCurrencyCode) {
			if (line.fxEvidenceId) throw new ActionError("No se admite FX para la moneda funcional", "APERTURA_SALDOS_NO_VERIFICABLES");
			debitos = debitos.add(debit);
			creditos = creditos.add(credit);
			valuedLines.push({
				cuentaCodigo: line.cuentaCodigo, cuentaContableId: accountByCode.get(line.cuentaCodigo)!,
				moneda: line.moneda, debito: debit.toString(), credito: credit.toString(),
				monedaFuncional: functionalCurrencyCode,
				debitoFuncional: debit.toString(), creditoFuncional: credit.toString(),
				tasaCambio: null, fxEvidenceId: null, fxEvidenceFingerprint: null, fxEvidence: null,
			});
			continue;
		}
		if (!line.fxEvidenceId || usedFxEvidenceIds.has(line.fxEvidenceId)) {
			throw new ActionError("No se admite reutilizar una evidencia FX en varias líneas", "APERTURA_SALDOS_NO_VERIFICABLES");
		}
		if (!line.lineId) throw new ActionError("La línea FX no está vinculada a una solicitud verificable", "APERTURA_SALDOS_NO_VERIFICABLES");
		usedFxEvidenceIds.add(line.fxEvidenceId);
		const accountId = accountByCode.get(line.cuentaCodigo)!;
		const expectedSourceId = `${solicitudId}:${line.lineId}:${accountId}`;
		const fx = await db.fxEvidence.findFirst({
			where: {
				fxEvidenceId: line.fxEvidenceId,
				tenantId,
				sourceType: "MANUAL_OPENING_LINE",
				sourceId: expectedSourceId,
				originalAmount: debit.greaterThan(0) ? debit : credit,
				originalCurrency: line.moneda,
				functionalCurrency: functionalCurrencyCode,
			cutoffAt: { lte: fechaInicio },
			},
			select: {
				fxEvidenceId: true, sourceType: true, sourceId: true, originalAmount: true, originalCurrency: true,
				functionalAmount: true, functionalCurrency: true, exchangeRate: true, rateEffectiveAt: true,
				cutoffAt: true, fxCatalogRateId: true, provenance: true, source: true,
				evidence: true, evidenceFingerprint: true, evidenceVersion: true,
			},
		});
		if (!fx || fx.sourceType !== "MANUAL_OPENING_LINE" || fx.sourceId !== expectedSourceId) {
			throw new ActionError("La evidencia FX no corresponde a esta solicitud, línea, cuenta, fecha o moneda", "APERTURA_SALDOS_NO_VERIFICABLES");
		}
		if (fx.rateEffectiveAt > fx.cutoffAt || fx.rateEffectiveAt > fechaInicio) {
			throw new ActionError("La fecha efectiva de la tasa no corresponde al corte de la evidencia", "APERTURA_SALDOS_NO_VERIFICABLES");
		}
		const verifiedFx = verifyAppliedFxEvidence({
			originalAmount: Number(fx.originalAmount), originalCurrency: fx.originalCurrency,
			functionalCurrency: fx.functionalCurrency, convertedAmount: Number(fx.functionalAmount),
			exchangeRate: Number(fx.exchangeRate), rateEffectiveAt: fx.rateEffectiveAt,
			fxProvenanceKind: fx.provenance, fxProvenanceSource: fx.source,
			fxCatalogRateId: fx.fxCatalogRateId, fxEvidenceFingerprint: fx.evidenceFingerprint,
			fxEvidenceVersion: fx.evidenceVersion,
		});
		const embeddedEvidence = fx.evidence as Record<string, unknown>;
		if (!verifiedFx || embeddedEvidence?.fxEvidenceFingerprint !== fx.evidenceFingerprint ||
			embeddedEvidence?.fxProvenanceKind !== fx.provenance ||
			embeddedEvidence?.fxProvenanceSource !== fx.source ||
			embeddedEvidence?.fxEvidenceVersion !== fx.evidenceVersion ||
			embeddedEvidence?.solicitudId !== solicitudId ||
			embeddedEvidence?.lineId !== line.lineId ||
			embeddedEvidence?.cuentaContableId !== accountId ||
			embeddedEvidence?.cutoffAt !== fx.cutoffAt.toISOString() ||
			embeddedEvidence?.originalAmount !== fx.originalAmount.toString() ||
			embeddedEvidence?.functionalAmount !== fx.functionalAmount.toString() ||
			embeddedEvidence?.exchangeRate !== fx.exchangeRate.toString()) {
			throw new ActionError("La evidencia FX no coincide con la conversión y huella canónicas", "APERTURA_SALDOS_NO_VERIFICABLES");
		}
		const catalogRate = fx.fxCatalogRateId ? await db.tasaCambio.findUnique({
			where: { tasaId: fx.fxCatalogRateId },
			select: { monedaOrigenId: true, monedaDestino: true, tasa: true, fechaVigencia: true },
		}) : null;
		if (!catalogRate || catalogRate.monedaOrigenId !== fx.originalCurrency ||
			catalogRate.monedaDestino !== fx.functionalCurrency ||
			!catalogRate.tasa.equals(fx.exchangeRate) || catalogRate.fechaVigencia.getTime() !== fx.rateEffectiveAt.getTime() ||
			catalogRate.fechaVigencia > fechaInicio) {
			throw new ActionError("La tasa de catálogo ya no coincide con la evidencia FX aprobada", "APERTURA_SALDOS_NO_VERIFICABLES");
		}
		const selectedRate = await exchangeRateProvider.getRateAsOf({
			sourceCurrency: fx.originalCurrency,
			targetCurrency: fx.functionalCurrency,
			boundaryAt: fx.cutoffAt,
			client: db as PrismaTypes.TransactionClient,
		});
		if (!selectedRate || selectedRate.tasaId !== fx.fxCatalogRateId ||
			!new Prisma.Decimal(selectedRate.tasa).equals(fx.exchangeRate) ||
			selectedRate.fechaVigencia.getTime() !== fx.rateEffectiveAt.getTime()) {
			throw new ActionError("La evidencia no corresponde a la tasa canónica más reciente al corte", "APERTURA_SALDOS_NO_VERIFICABLES");
		}
		if (fx.functionalAmount.decimalPlaces() > 4 || fx.exchangeRate.decimalPlaces() > 10) {
			throw new ActionError("La evidencia FX excede la precisión admitida por el libro mayor", "APERTURA_SALDOS_NO_VERIFICABLES");
		}
		const functionalDebit = debit.greaterThan(0) ? fx.functionalAmount : new Prisma.Decimal(0);
		const functionalCredit = credit.greaterThan(0) ? fx.functionalAmount : new Prisma.Decimal(0);
		debitos = debitos.add(functionalDebit);
		creditos = creditos.add(functionalCredit);
		valuedLines.push({
			cuentaCodigo: line.cuentaCodigo, cuentaContableId: accountByCode.get(line.cuentaCodigo)!,
			moneda: line.moneda, debito: debit.toString(), credito: credit.toString(),
			monedaFuncional: functionalCurrencyCode,
			debitoFuncional: functionalDebit.toString(), creditoFuncional: functionalCredit.toString(),
			tasaCambio: fx.exchangeRate.toString(), fxEvidenceId: line.fxEvidenceId ?? null,
			fxEvidenceFingerprint: fx.evidenceFingerprint,
			fxEvidence: {
				sourceType: fx.sourceType, sourceId: fx.sourceId,
				originalAmount: fx.originalAmount.toString(), originalCurrency: fx.originalCurrency,
				functionalAmount: fx.functionalAmount.toString(), functionalCurrency: fx.functionalCurrency,
				rateEffectiveAt: fx.rateEffectiveAt.toISOString(), cutoffAt: fx.cutoffAt.toISOString(),
				provenance: fx.provenance, source: fx.source, fxCatalogRateId: fx.fxCatalogRateId,
				evidenceFingerprint: fx.evidenceFingerprint, evidenceVersion: fx.evidenceVersion,
			},
		});
	}
	if (!debitos.equals(creditos)) throw new ActionError("El cuadre manual no balancea en moneda funcional", "APERTURA_SALDOS_NO_VERIFICABLES");
	return {
		valuedLines,
		fingerprints: valuedLines.map((line) => line.fxEvidenceFingerprint).filter((value): value is string => value !== null).sort(),
	};
}

/** @description Concilia todas las líneas de las cuentas bancarias declaradas. */
async function validateOpeningBanks(db: PrismaTypes.TransactionClient, tenantId: string, user: AuthenticatedUser, functionalCurrencyCode: string, value: unknown, lines: Array<{ cuentaContableId: string; moneda: string; debito: string; credito: string }>): Promise<void> {
  if (value == null) return;
  const { cuentas } = initialBankDraftSchema.parse({ cuentas: value });
  if (cuentas.some((account) => account.moneda !== functionalCurrencyCode)) {
    requireFeature(user, 'multi-moneda', 'inicializar cuentas en moneda extranjera');
  }
  const currencies = await db.moneda.findMany({ where: { codigo: { in: cuentas.map((account) => account.moneda) }, isActive: true }, select: { codigo: true } });
  if (new Set(currencies.map((currency) => currency.codigo)).size !== new Set(cuentas.map((account) => account.moneda)).size) throw new ActionError("Una moneda no existe o está inactiva", "APERTURA_SALDOS_NO_VERIFICABLES");
  const roles = await db.cuentaRolTenant.findMany({ where: { tenantId, rol: { in: ['BANCOS', 'CAJA_PRINCIPAL'] }, cuenta: { activa: true, aceptaMovimiento: true, tipo: 'ACTIVO' } }, select: { rol: true, cuentaId: true } });
  for (const account of cuentas) {
    const role = account.tipoCuenta === 'EFECTIVO' ? 'CAJA_PRINCIPAL' : 'BANCOS';
    if (!roles.some((entry) => entry.rol === role && entry.cuentaId === account.cuentaContableId)) {
      throw new ActionError("La cuenta contable no corresponde al rol de tesorería", "APERTURA_SALDOS_NO_VERIFICABLES");
    }
  }
  const unsupportedRoles = await db.cuentaRolTenant.findMany({
    where: { tenantId, rol: { in: ['INVENTARIOS', 'CXC_CLIENTES', 'ANTICIPOS_CLIENTES', 'PRESTAMOS_OTORGADOS', 'CXP_PROVEEDORES', 'ANTICIPOS_PROVEEDORES', 'DEUDAS_RECIBIDAS'] } },
    select: { cuentaId: true },
  });
  const unsupportedIds = new Set(unsupportedRoles.map((entry) => entry.cuentaId));
  if (lines.some((line) => unsupportedIds.has(line.cuentaContableId) && (!new Prisma.Decimal(line.debito).isZero() || !new Prisma.Decimal(line.credito).isZero()))) {
    throw new ActionError("La apertura contiene saldos auxiliares que aún no se pueden inicializar de forma coordinada", "APERTURA_SALDOS_NO_VERIFICABLES");
  }
  const ids = new Set(roles.map((entry) => entry.cuentaId));
  const lineAccounts = await db.cuentaContable.findMany({
    where: { tenantId, cuentaContableId: { in: lines.map((line) => line.cuentaContableId) }, activa: true, aceptaMovimiento: true },
    select: { cuentaContableId: true, tipo: true },
  });
  const byId = new Map(lineAccounts.map((account) => [account.cuentaContableId, account.tipo]));
  if (lines.some((line) => !ids.has(line.cuentaContableId) && byId.get(line.cuentaContableId) !== 'PATRIMONIO')) {
    throw new ActionError("Solo se admiten tesorería y patrimonio en esta apertura", "APERTURA_SALDOS_NO_VERIFICABLES");
  }
  try {
    reconcileInitialBankBalances(cuentas, lines.filter((line) => ids.has(line.cuentaContableId)));
  } catch {
    throw new ActionError("Los saldos bancarios no coinciden con la apertura", "APERTURA_SALDOS_NO_VERIFICABLES");
  }
}

/** @description Registra líneas manuales de apertura pendientes de aprobación. */
export const solicitarAperturaManualAction = withAction(
	async (input: z.infer<typeof solicitudAperturaSchema>, user: AuthenticatedUser) => {
		const tenantId = requireTenant(user);
		requireFeature(user, "contabilidad", "solicitar apertura contable manual");
		const parsed = solicitudAperturaSchema.parse(input);
		if (new Date(parsed.fechaInicio) > new Date(parsed.fechaFin)) {
			throw new ActionError("La fecha de inicio no puede ser posterior a la fecha de fin", "FECHAS_INVALIDAS");
		}
		const policy = await getRequiredTenantAccountingPolicy(tenantId);
		if (parsed.cuentasBancarias?.some((account) => account.moneda !== policy.functionalCurrencyCode)) {
			requireFeature(user, "multi-moneda", "inicializar cuentas en moneda extranjera");
		}
		const idempotencyPayloadHash = hashImmutableFinancialEvidence({
			tenantId, solicitadaPor: user.userId,
			tipo: parsed.tipo,
			fechaInicio: new Date(parsed.fechaInicio).toISOString(),
			fechaFin: new Date(parsed.fechaFin).toISOString(),
			observaciones: parsed.observaciones ?? null,
			categoria: parsed.categoria ?? CategoriaPeriodo.ORDINARIO,
			modoContable: parsed.modoContable ?? ModoContable.CAJA,
			functionalCurrencyCode: policy.functionalCurrencyCode,
			lineas: parsed.lineas,
			...(parsed.cuentasBancarias ? { cuentasBancarias: parsed.cuentasBancarias } : {}),
		});
		let result: { solicitud: { solicitudId: string; estado: string }; replayed: boolean };
		try {
			result = await prisma.$transaction(async (tx) => {
			await acquireAccountingTenantLock(tx, tenantId);
			const existing = await tx.aperturaPeriodoSolicitud.findFirst({
				where: { tenantId, solicitadaPor: user.userId, idempotencyKey: parsed.idempotencyKey },
			});
			if (existing) {
				if (existing.idempotencyPayloadHash !== idempotencyPayloadHash) {
					throw new ActionError("La clave de idempotencia ya se usó con otra solicitud", "IDEMPOTENCY_CONFLICT");
				}
				return { solicitud: existing, replayed: true };
			}
			const initialLines = parsed.lineas.map((line, index) => ({ ...line, lineId: `line-${index + 1}` }));
			const created = await tx.aperturaPeriodoSolicitud.create({
				data: {
				tenantId,
				tipo: parsed.tipo as never,
				fechaInicio: new Date(parsed.fechaInicio),
				fechaFin: new Date(parsed.fechaFin),
				observaciones: parsed.observaciones,
				categoria: parsed.categoria as never,
				modoContable: parsed.modoContable,
				functionalCurrencyCode: policy.functionalCurrencyCode,
				lineas: initialLines as unknown as Prisma.InputJsonValue,
				...(parsed.cuentasBancarias ? { cuentasBancarias: parsed.cuentasBancarias as Prisma.InputJsonValue } : {}),
				idempotencyKey: parsed.idempotencyKey,
				idempotencyPayloadHash,
				solicitadaPor: user.userId,
				},
			});
			const accounts = await tx.cuentaContable.findMany({
				where: { tenantId, codigo: { in: parsed.lineas.map((line) => line.cuentaCodigo) }, activa: true, aceptaMovimiento: true },
				select: { cuentaContableId: true, codigo: true },
			});
			const accountByCode = new Map(accounts.map((account) => [account.codigo, account.cuentaContableId]));
			if (accountByCode.size !== new Set(parsed.lineas.map((line) => line.cuentaCodigo)).size) {
				throw new ActionError("Una o más cuentas no existen, no pertenecen a la empresa o no aceptan movimientos", "APERTURA_SALDOS_NO_VERIFICABLES");
			}
			const openingStart = new Date(parsed.fechaInicio);
			const captureCutoffAt = new Date(Math.min(openingStart.getTime(), Date.now() - 1_000));
			const rateByCurrency = new Map<string, ReturnType<typeof exchangeRateProvider.getRateAsOf>>();
			const getRate = (currency: string) => {
				let ratePromise = rateByCurrency.get(currency);
				if (!ratePromise) {
					ratePromise = exchangeRateProvider.getRateAsOf({
						sourceCurrency: currency,
						targetCurrency: policy.functionalCurrencyCode,
						boundaryAt: captureCutoffAt,
						client: tx,
					});
					rateByCurrency.set(currency, ratePromise);
				}
				return ratePromise;
			};
			const persistedLines = await Promise.all(initialLines.map(async (line) => {
				if (line.moneda === policy.functionalCurrencyCode) return line;
				const accountId = accountByCode.get(line.cuentaCodigo)!;
				const rate = await getRate(line.moneda);
				if (!rate || rate.fechaVigencia > captureCutoffAt || rate.fechaVigencia > openingStart) {
					throw new ActionError("No existe una tasa de cambio canónica vigente para la fecha de apertura", "APERTURA_SALDOS_NO_VERIFICABLES");
				}
				const amount = new Prisma.Decimal(line.debito).greaterThan(0)
					? new Prisma.Decimal(line.debito) : new Prisma.Decimal(line.credito);
				const rateDecimal = new Prisma.Decimal(rate.tasa).toDecimalPlaces(10);
				const functionalAmount = amount.mul(rateDecimal).toDecimalPlaces(4);
				if (!functionalAmount.greaterThan(0)) {
					throw new ActionError("La conversión FX no produce un importe funcional válido", "APERTURA_SALDOS_NO_VERIFICABLES");
				}
				const sourceId = `${created.solicitudId}:${line.lineId}:${accountId}`;
				const canonical = buildAppliedFxEvidence({
					originalAmount: amount.toNumber(), originalCurrency: line.moneda,
					functionalCurrency: policy.functionalCurrencyCode,
					exchangeRate: rateDecimal.toNumber(), convertedAmount: functionalAmount.toNumber(),
					rateEffectiveAt: rate.fechaVigencia, source: "TasaCambio catalog",
					fxCatalogRateId: rate.tasaId,
				});
				const evidence = {
					...canonical, solicitudId: created.solicitudId, lineId: line.lineId,
					cuentaContableId: accountId, originalAmount: amount.toString(), originalCurrency: line.moneda,
					functionalAmount: functionalAmount.toString(), functionalCurrency: policy.functionalCurrencyCode,
					exchangeRate: rateDecimal.toString(), cutoffAt: captureCutoffAt.toISOString(),
				};
				const stored = await tx.fxEvidence.create({ data: {
					tenantId, sourceType: "MANUAL_OPENING_LINE", sourceId,
					originalAmount: amount, originalCurrency: line.moneda,
					functionalAmount, functionalCurrency: policy.functionalCurrencyCode,
					exchangeRate: rateDecimal, rateEffectiveAt: rate.fechaVigencia,
					cutoffAt: captureCutoffAt, fxCatalogRateId: rate.tasaId,
					provenance: canonical.fxProvenanceKind, source: canonical.fxProvenanceSource,
					evidence, evidenceFingerprint: canonical.fxEvidenceFingerprint,
					evidenceVersion: canonical.fxEvidenceVersion,
				} });
				return { ...line, fxEvidenceId: stored.fxEvidenceId };
			}));
			await tx.aperturaPeriodoSolicitud.update({
				where: { solicitudId: created.solicitudId, tenantId },
				data: { lineas: persistedLines as unknown as Prisma.InputJsonValue },
			});
			await AuditLogService.logStrict({ accion: "CREATE", entidad: "CIERRE_CONTABLE", entidadId: created.solicitudId, usuarioId: user.userId, detalles: { accion: "SOLICITAR_APERTURA_MANUAL", functionalCurrencyCode: policy.functionalCurrencyCode } }, tx);
			return { solicitud: created, replayed: false };
			}, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
		} catch (error) {
			if (!(error && typeof error === "object" && "code" in error && error.code === "P2002")) throw error;
			const concurrentReplay = await prisma.aperturaPeriodoSolicitud.findFirst({
				where: { tenantId, solicitadaPor: user.userId, idempotencyKey: parsed.idempotencyKey },
			});
			if (!concurrentReplay) throw error;
			if (concurrentReplay.idempotencyPayloadHash !== idempotencyPayloadHash) {
				throw new ActionError("La clave de idempotencia ya se usó con otra solicitud", "IDEMPOTENCY_CONFLICT");
			}
			result = { solicitud: concurrentReplay, replayed: true };
		}
		return { solicitudId: result.solicitud.solicitudId, estado: result.solicitud.estado, replayed: result.replayed };
	},
);

/** @description Aprueba una solicitud inmutable de apertura; aún no crea el período. */
export const aprobarAperturaManualAction = withAction(
	async (input: z.infer<typeof solicitudIdSchema>, user: AuthenticatedUser) => {
		const tenantId = requireTenant(user);
		requirePeriodManagementAccess(user, "aprobar apertura contable manual");
		requirePermission(user, "financiero.apertura.aprobar", "aprobar aperturas contables");
		const { solicitudId } = solicitudIdSchema.parse(input);
		const approval = await prisma.$transaction(async (tx) => {
			const solicitud = await tx.aperturaPeriodoSolicitud.findFirst({
				where: { solicitudId, tenantId, estado: "PENDIENTE" },
			});
			if (!solicitud) throw new ActionError("Solicitud pendiente no encontrada", "NOT_FOUND");
			const policy = await getRequiredTenantAccountingPolicy(tenantId, tx);
			if (policy.functionalCurrencyCode !== solicitud.functionalCurrencyCode) {
				throw new ActionError("La moneda funcional cambió; revise la solicitud", "APERTURA_SALDOS_NO_VERIFICABLES");
			}
			const lines = z.array(manualOpeningLineSchema).parse(solicitud.lineas);
			const verification = await verifyManualOpening(tx, tenantId, policy.functionalCurrencyCode, solicitud.solicitudId, solicitud.fechaInicio, lines);
			await validateOpeningBanks(tx, tenantId, user, policy.functionalCurrencyCode, solicitud.cuentasBancarias, verification.valuedLines);
			if (solicitud.cuentasBancarias != null) {
				throw new ActionError("La carga inicial aún no puede confirmarse hasta conciliar los saldos operativos", "INICIALIZACION_NO_DISPONIBLE");
			}
			const approvedAt = new Date();
			const approvalHash = hashImmutableFinancialEvidence({
				solicitudId, tenantId, solicitedBy: solicitud.solicitadaPor, approvedBy: user.userId,
				approvedAt: approvedAt.toISOString(), functionalCurrencyCode: policy.functionalCurrencyCode,
				fechaInicio: solicitud.fechaInicio.toISOString(), fechaFin: solicitud.fechaFin.toISOString(),
				tipo: solicitud.tipo, categoria: solicitud.categoria, modoContable: solicitud.modoContable,
				observaciones: solicitud.observaciones, lineas: solicitud.lineas,
				...(solicitud.cuentasBancarias ? { cuentasBancarias: solicitud.cuentasBancarias } : {}),
				fxFingerprints: verification.fingerprints, lineasValuadas: verification.valuedLines,
			});
			const updated = await tx.aperturaPeriodoSolicitud.updateMany({
				where: { solicitudId, tenantId, estado: "PENDIENTE", hashAprobacion: null },
				data: { estado: "APROBADA", aprobadaPor: user.userId, aprobadaAt: approvedAt, hashAprobacion: approvalHash },
			});
			if (updated.count !== 1) throw new ActionError("La solicitud cambió durante la aprobación", "APERTURA_SALDOS_NO_VERIFICABLES");
			await AuditLogService.logStrict({ accion: "CREATE", entidad: "CIERRE_CONTABLE", entidadId: solicitudId, usuarioId: user.userId, detalles: { accion: "APROBAR_SOLICITUD", hashAprobacion: approvalHash, functionalCurrencyCode: policy.functionalCurrencyCode } }, tx);
			return { hashAprobacion: approvalHash };
		}, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
		return { solicitudId, estado: "APROBADA", hashAprobacion: approval.hashAprobacion };
	},
);

/** @description Consume atómicamente una aprobación y abre el período sin asientos automáticos. */
export const abrirPeriodoManualAprobadoAction = withAction(
	async (input: z.infer<typeof solicitudIdSchema>, user: AuthenticatedUser) => {
		const tenantId = requireTenant(user);
		requirePeriodManagementAccess(user, "abrir período con cuadre manual aprobado");
		requirePermission(user, "financiero.apertura.aprobar", "abrir períodos contables manuales");
		const { solicitudId } = solicitudIdSchema.parse(input);
		const periodo = await prisma.$transaction(async (tx) => {
			const openingLockAcquired = await tryAcquireAccountingOpeningLock(tx, tenantId, solicitudId);
			if (!openingLockAcquired) {
				throw new ActionError(
					"La apertura ya está siendo consumida por otra ejecución concurrente",
					"APERTURA_SALDOS_NO_VERIFICABLES",
				);
			}
			await acquireAccountingTenantLock(tx, tenantId);
			const solicitud = await tx.aperturaPeriodoSolicitud.findFirst({
				where: { solicitudId, tenantId, estado: { in: ["APROBADA", "CONSUMIDA"] } },
			});
			if (!solicitud || !solicitud.hashAprobacion || !solicitud.aprobadaAt) {
				throw new ActionError("La solicitud no cuenta con aprobación verificable", "APERTURA_SALDOS_NO_VERIFICABLES");
			}
			const historicalLine = z.object({ cuentaContableId: z.string(), moneda: z.string(), debito: z.string(), credito: z.string(), debitoFuncional: z.string(), creditoFuncional: z.string(), tasaCambio: z.string().nullable(), fxEvidenceId: z.string().nullable(), fxEvidenceFingerprint: z.string().nullable(), monedaFuncional: z.string(), fxEvidence: z.unknown() }).passthrough();
			const historicalSchema = z.object({ lineas: z.array(historicalLine), fxFingerprints: z.array(z.string()) }).passthrough();
			const priorOpening = solicitud.estado === "CONSUMIDA" && solicitud.periodoId
				? await tx.aperturaPeriodo.findFirst({ where: { tenantId, periodoId: solicitud.periodoId } }) : null;
			const historical = solicitud.estado === "CONSUMIDA" ? historicalSchema.safeParse(priorOpening?.detalleJson) : null;
			if (historical && !historical.success) throw new ActionError("La evidencia histórica no se puede verificar", "APERTURA_SALDOS_NO_VERIFICABLES");
			const policy = solicitud.estado === "CONSUMIDA" ? { functionalCurrencyCode: solicitud.functionalCurrencyCode } : await getRequiredTenantAccountingPolicy(tenantId, tx);
			const lines = z.array(manualOpeningLineSchema).parse(solicitud.lineas);
			const verification = historical?.success ? { valuedLines: historical.data.lineas, fingerprints: historical.data.fxFingerprints } : await verifyManualOpening(tx, tenantId, policy.functionalCurrencyCode, solicitud.solicitudId, solicitud.fechaInicio, lines);
			if (solicitud.estado !== "CONSUMIDA") await validateOpeningBanks(tx, tenantId, user, policy.functionalCurrencyCode, solicitud.cuentasBancarias, verification.valuedLines);
			const expectedHash = hashImmutableFinancialEvidence({
				solicitudId, tenantId, solicitedBy: solicitud.solicitadaPor,
				approvedBy: solicitud.aprobadaPor, approvedAt: solicitud.aprobadaAt.toISOString(),
				functionalCurrencyCode: policy.functionalCurrencyCode,
				fechaInicio: solicitud.fechaInicio.toISOString(), fechaFin: solicitud.fechaFin.toISOString(),
				tipo: solicitud.tipo, categoria: solicitud.categoria, modoContable: solicitud.modoContable,
				observaciones: solicitud.observaciones,
				lineas: solicitud.lineas, ...(solicitud.cuentasBancarias ? { cuentasBancarias: solicitud.cuentasBancarias } : {}), fxFingerprints: verification.fingerprints,
				lineasValuadas: verification.valuedLines,
			});
			if (expectedHash !== solicitud.hashAprobacion) throw new ActionError("La evidencia cambió desde la aprobación", "APERTURA_SALDOS_NO_VERIFICABLES");
			if (solicitud.estado === "CONSUMIDA") {
				if (!solicitud.cuentasBancarias) {
					if (solicitud.consumoEvidencia != null || solicitud.consumoHash != null || solicitud.consumidaPor != null || !solicitud.periodoId) {
						throw new ActionError("La apertura registrada no se puede verificar", "APERTURA_SALDOS_NO_VERIFICABLES");
					}
					const detailSchema = z.object({
						solicitudId: z.string(), hashAprobacion: z.string(), asientoId: z.string(),
						origen: z.literal("CUADRE_MANUAL_APROBADO"), functionalCurrencyCode: z.string(),
					}).passthrough();
					const detail = detailSchema.safeParse(priorOpening?.detalleJson);
					if (!detail.success || detail.data.solicitudId !== solicitudId || detail.data.hashAprobacion !== solicitud.hashAprobacion || detail.data.functionalCurrencyCode !== policy.functionalCurrencyCode) {
						throw new ActionError("La apertura registrada no se puede verificar", "APERTURA_SALDOS_NO_VERIFICABLES");
					}
					const [period, entry] = await Promise.all([
						tx.periodoContable.findFirst({ where: { tenantId, periodoId: solicitud.periodoId } }),
						tx.asiento.findFirst({ where: {
							tenantId, asientoId: detail.data.asientoId, periodoId: solicitud.periodoId,
							origenTipo: "apertura_manual", origenId: solicitudId,
						}, include: { lineas: { orderBy: { orden: "asc" } } } }),
					]);
					if (!period || period.periodoId !== solicitud.periodoId || period.tenantId !== tenantId || !entry || entry.asientoId !== detail.data.asientoId || entry.lineas.length !== verification.valuedLines.length) {
						throw new ActionError("La apertura registrada no se puede verificar", "APERTURA_SALDOS_NO_VERIFICABLES");
					}
					for (let i = 0; i < verification.valuedLines.length; i++) {
						const line = entry.lineas[i]; const expected = verification.valuedLines[i];
						if (!line || line.cuentaId !== expected.cuentaContableId || !line.debe.eq(expected.debitoFuncional) || !line.haber.eq(expected.creditoFuncional) || line.monedaOriginal !== expected.moneda || !line.montoOriginal?.eq(new Prisma.Decimal(expected.debito).greaterThan(0) ? expected.debito : expected.credito) || (line.tasaCambio?.toString() ?? null) !== expected.tasaCambio || line.fxEvidenceFingerprint !== expected.fxEvidenceFingerprint) {
							throw new ActionError("La apertura registrada no se puede verificar", "APERTURA_SALDOS_NO_VERIFICABLES");
						}
					}
					return period;
				}
				const receiptSchema = z.object({ periodoId: z.string(), asientoId: z.string(), bancoIds: z.array(z.string()).min(1), hashAprobacion: z.string(), usuarioId: z.string() }).strict();
				const receipt = receiptSchema.safeParse(solicitud.consumoEvidencia);
				if (!receipt.success || !solicitud.cuentasBancarias || solicitud.consumidaPor !== receipt.data.usuarioId || receipt.data.hashAprobacion !== solicitud.hashAprobacion || receipt.data.periodoId !== solicitud.periodoId || hashImmutableFinancialEvidence(receipt.data) !== solicitud.consumoHash) throw new ActionError("La apertura registrada no se puede verificar", "APERTURA_SALDOS_NO_VERIFICABLES");
				const banks = initialBankDraftSchema.parse({ cuentas: solicitud.cuentasBancarias }).cuentas;
				if (banks.length !== receipt.data.bancoIds.length || new Set(receipt.data.bancoIds).size !== banks.length) throw new ActionError("La apertura registrada no se puede verificar", "APERTURA_SALDOS_NO_VERIFICABLES");
				const [period, opening, entry, storedBanks] = await Promise.all([
					tx.periodoContable.findFirst({ where: { tenantId, periodoId: receipt.data.periodoId } }),
					tx.aperturaPeriodo.findFirst({ where: { tenantId, periodoId: receipt.data.periodoId } }),
					tx.asiento.findFirst({ where: { tenantId, asientoId: receipt.data.asientoId, periodoId: receipt.data.periodoId, origenTipo: "apertura_manual", origenId: solicitudId }, include: { lineas: { orderBy: { orden: "asc" } } } }),
					tx.cuentaBancaria.findMany({ where: { tenantId, cuentaId: { in: receipt.data.bancoIds } } }),
				]);
				const detail = z.object({ solicitudId: z.string(), hashAprobacion: z.string(), asientoId: z.string() }).passthrough().safeParse(opening?.detalleJson);
				if (!period || !entry || !detail.success || detail.data.solicitudId !== solicitudId || detail.data.hashAprobacion !== solicitud.hashAprobacion || detail.data.asientoId !== entry.asientoId || entry.lineas.length !== verification.valuedLines.length || storedBanks.length !== banks.length) throw new ActionError("La apertura registrada no se puede verificar", "APERTURA_SALDOS_NO_VERIFICABLES");
				for (let i = 0; i < banks.length; i++) {
					const bank = storedBanks.find((item) => item.cuentaId === receipt.data.bancoIds[i]);
					if (!bank || bank.cuentaContableInicialId !== banks[i].cuentaContableId) throw new ActionError("La apertura registrada no se puede verificar", "APERTURA_SALDOS_NO_VERIFICABLES");
				}
				for (let i = 0; i < verification.valuedLines.length; i++) {
					const line = entry.lineas[i]; const expected = verification.valuedLines[i];
					if (!line || line.cuentaId !== expected.cuentaContableId || !line.debe.eq(expected.debitoFuncional) || !line.haber.eq(expected.creditoFuncional) || line.monedaOriginal !== expected.moneda || !line.montoOriginal?.eq(new Prisma.Decimal(expected.debito).greaterThan(0) ? expected.debito : expected.credito) || (line.tasaCambio?.toString() ?? null) !== expected.tasaCambio || line.fxEvidenceFingerprint !== expected.fxEvidenceFingerprint) throw new ActionError("La apertura registrada no se puede verificar", "APERTURA_SALDOS_NO_VERIFICABLES");
				}
				return period;
			}
			if (solicitud.cuentasBancarias != null) {
				throw new ActionError("La carga inicial aún no puede confirmarse hasta conciliar los saldos operativos", "INICIALIZACION_NO_DISPONIBLE");
			}

			const createdBankIds: string[] = [];
			if (solicitud.cuentasBancarias != null) {
				const { cuentas } = initialBankDraftSchema.parse({ cuentas: solicitud.cuentasBancarias });
				if ((await tx.cuentaBancaria.count({ where: { tenantId } })) || (await tx.asiento.count({ where: { tenantId } })) || (await tx.aperturaPeriodo.count({ where: { tenantId } }))) {
					throw new ActionError("Ya existen cuentas bancarias para esta empresa", "INITIALIZATION_NOT_EMPTY");
				}
				for (const cuenta of cuentas) {
					const created = await tx.cuentaBancaria.create({ data: {
						tenantId, cuentaContableInicialId: cuenta.cuentaContableId, nombreCuenta: cuenta.nombreCuenta, nombreBanco: cuenta.nombreBanco,
						numeroCuenta: cuenta.numeroCuenta, tipoCuenta: cuenta.tipoCuenta,
						moneda: cuenta.moneda, saldo: Number(cuenta.saldo),
					} });
					createdBankIds.push(created.cuentaId);
					await AuditLogService.logStrict({ accion: "CREATE", entidad: "CUENTA_BANCARIA", entidadId: created.cuentaId, usuarioId: user.userId, detalles: { accion: "APERTURA_MANUAL", solicitudId, cuentaContableId: cuenta.cuentaContableId, moneda: cuenta.moneda, saldoInicial: cuenta.saldo } }, tx);
				}
			}
			const p = await PeriodoContableService.abrirPeriodo({
				tenantId, tipo: solicitud.tipo as unknown as TipoPeriodo, fechaInicio: solicitud.fechaInicio, fechaFin: solicitud.fechaFin,
				observaciones: solicitud.observaciones ?? undefined, categoria: solicitud.categoria as never, modoContable: solicitud.modoContable,
			}, user.userId, tx);
			const diario = await tx.diario.findFirst({
				where: { tenantId, tipo: "APERTURA_CIERRE", activo: true },
			});
			if (!diario) throw new ActionError("No existe un diario de apertura/cierre activo", "DIARIO_NO_ENCONTRADO");
			const asiento = await insertarAsientoConNumeracion(tx, { tenantId, userId: user.userId }, {
				diarioId: diario.diarioId,
				periodoId: p.periodoId,
				fecha: solicitud.fechaInicio,
				descripcion: "Asiento de apertura manual aprobado",
				origenTipo: "apertura_manual",
				origenId: solicitudId,
				createdBy: user.userId,
				lineas: verification.valuedLines.map((line, index) => ({
					orden: index + 1,
					cuentaId: line.cuentaContableId,
					debe: new Prisma.Decimal(line.debitoFuncional),
					haber: new Prisma.Decimal(line.creditoFuncional),
					monedaOriginal: line.moneda,
					montoOriginal: new Prisma.Decimal(line.debito).greaterThan(0)
						? new Prisma.Decimal(line.debito)
						: new Prisma.Decimal(line.credito),
					tasaCambio: line.tasaCambio ? new Prisma.Decimal(line.tasaCambio) : null,
					fxEvidenceFingerprint: line.fxEvidenceFingerprint,
					referencia: line.fxEvidenceId ? `FX ${line.fxEvidenceId}` : "Apertura manual",
				})),
			});
			await AperturaPeriodoService.createManualApertura(
				p.periodoId,
				tenantId,
				user.userId,
				{ ...solicitud, fxFingerprints: verification.fingerprints, lineasValuadas: verification.valuedLines, asientoId: asiento.asientoId },
				tx,
			);
			const receipt = { periodoId: p.periodoId, asientoId: asiento.asientoId, bancoIds: createdBankIds, hashAprobacion: solicitud.hashAprobacion, usuarioId: user.userId };
			const consumed = await tx.aperturaPeriodoSolicitud.updateMany({
				where: { solicitudId, tenantId, estado: "APROBADA", hashAprobacion: solicitud.hashAprobacion },
				data: { estado: "CONSUMIDA", consumidaAt: new Date(), periodoId: p.periodoId, ...(solicitud.cuentasBancarias ? { consumoEvidencia: receipt, consumoHash: hashImmutableFinancialEvidence(receipt), consumidaPor: user.userId } : {}) },
			});
			if (consumed.count !== 1) throw new ActionError("La aprobación ya fue consumida", "APERTURA_SALDOS_NO_VERIFICABLES");
			await AuditLogService.logStrict({ accion: "CREATE", entidad: "CIERRE_CONTABLE", entidadId: p.periodoId, usuarioId: user.userId, detalles: { accion: "ABRIR_MANUAL", solicitudId, hashAprobacion: solicitud.hashAprobacion, aprobadaPor: solicitud.aprobadaPor, asientoId: asiento.asientoId } }, tx);
			return p;
		});
		await invalidateCache(tenantId);
		revalidatePath("/busy/contabilidad/periodos");
		return { periodo };
	},
);

/**
 * Schema para cerrar un período existente.
 */
const cerrarPeriodoSchema = z.object({
	periodoId: z.string().min(1, "El ID del período es obligatorio"),
});

/**
 * Schema para reaperturar un período aprobado.
 * El motivo es obligatorio con mínimo 10 caracteres.
 */
const reabrirPeriodoSchema = z.object({
	periodoId: z.string().min(1, "El ID del período es obligatorio"),
	motivo: z.string().min(10, "El motivo debe tener al menos 10 caracteres"),
});

/**
 * Schema para aprobar un período cerrado.
 */
const aprobarPeriodoSchema = z.object({
	periodoId: z.string().min(1, "El ID del período es obligatorio"),
});

// ── Queries ───────────────────────────────────────────────────────────────

/**
 * @description Lista los períodos contables del tenant con filtros opcionales.
 *
 * @param {Object} input - Parámetros de filtrado y paginación.
 * @param {TipoPeriodo} [input.tipo] - Filtrar por tipo de período.
 * @param {EstadoPeriodo} [input.estado] - Filtrar por estado.
 * @param {number} [input.page=1] - Página actual.
 * @param {number} [input.limit=50] - Items por página.
 * @param {AuthenticatedUser} user - Usuario autenticado (inyectado por withAction).
 * @returns {Object} Lista de períodos con paginación.
 */
export const listarPeriodosAction = withAction(
	async (
		input: {
			tipo?: TipoPeriodo;
			estado?: EstadoPeriodo;
			page?: number;
			limit?: number;
		} = {},
		user: AuthenticatedUser,
	) => {
		requirePeriodManagementAccess(user, 'gestionar períodos contables');
		const tenantId = requireTenant(user);
		const { tipo, estado, page = 1, limit = 50 } = input;

		const where: Record<string, unknown> = { tenantId };
		if (tipo) where.tipo = tipo;
		if (estado) where.estado = estado;

		const [periodos, total] = await Promise.all([
			prisma.periodoContable.findMany({
				where,
				orderBy: [{ fechaInicio: "desc" }],
				skip: (page - 1) * limit,
				take: limit,
				include: {
					auditoria: {
						orderBy: { timestamp: "desc" },
						take: 1,
						select: { evento: true, timestamp: true, actor: true },
					},
					_count: {
						select: { subperiodos: true },
					},
				},
			}),
			prisma.periodoContable.count({ where }),
		]);

		// Enriquecer cada período con stats y blockers
		const periodosConStats = await Promise.all(
			periodos.map(async (p) => {
				const blockers: string[] = [];

				// Verificar si tiene hash de integridad cuando está cerrado
				if (
					(p.estado === EstadoPeriodo.CERRADO ||
						p.estado === EstadoPeriodo.APROBADO) &&
					!p.hashIntegridad
				) {
					blockers.push("El período no tiene hash de integridad");
				}

				const ultimaAuditoria = p.auditoria[0] ?? null;

				return {
					...p,
					codigo: p.codigo ?? undefined,
					categoria: p.categoria,
					resumenJson: undefined, // no enviar datos pesados al cliente
					hashIntegridad: p.hashIntegridad ?? null,
					tieneHash: Boolean(p.hashIntegridad),
					subperiodosCount: p._count.subperiodos,
					periodoPadreId: p.periodoPadreId,
					abiertoPorId: p.abiertoPorId,
					fechaApertura: p.fechaApertura?.toISOString() ?? null,
					cerradoPor: p.cerradoPor,
					cerradoAt: p.cerradoAt?.toISOString() ?? null,
					aprobadoPor: p.aprobadoPor,
					aprobadoAt: p.aprobadoAt?.toISOString() ?? null,
					reabiertoPorId: p.reabiertoPorId,
					fechaReapertura: p.fechaReapertura?.toISOString() ?? null,
					segundoAprobadorId: p.segundoAprobadorId,
					ultimaAuditoria: ultimaAuditoria
						? {
								evento: ultimaAuditoria.evento,
								timestamp: ultimaAuditoria.timestamp.toISOString(),
								actor: ultimaAuditoria.actor,
							}
						: null,
					blockers,
				};
			}),
		);

		return {
			periodos: periodosConStats,
			pagination: {
				page,
				limit,
				total,
				totalPages: Math.ceil(total / limit),
			},
		};
	},
);

/**
 * @description Obtiene el detalle de un período con su timeline de auditoría.
 *
 * @param {string} periodoId - ID del período a consultar.
 * @param {AuthenticatedUser} user - Usuario autenticado (inyectado por withAction).
 * @returns {Object} Detalle del período con auditoría.
 */
export const obtenerPeriodoAction = withAction(
	async (periodoId: string, user: AuthenticatedUser) => {
		requirePeriodManagementAccess(user, 'consultar períodos contables');
			requirePeriodManagementAccess(user, 'verificar operaciones pendientes del período');
		const tenantId = requireTenant(user);

		const periodo = await prisma.periodoContable.findFirst({
			where: { periodoId, tenantId },
			include: {
				snapshots: { orderBy: { createdAt: "desc" } },
				auditoria: { orderBy: { timestamp: "desc" } },
				apertura: true,
				subperiodos: {
					select: {
						periodoId: true,
						codigo: true,
						tipo: true,
						estado: true,
						fechaInicio: true,
						fechaFin: true,
					},
					orderBy: { fechaInicio: "asc" },
				},
				periodoPadre: {
					select: {
						periodoId: true,
						codigo: true,
						tipo: true,
						estado: true,
					},
				},
			},
		});

		if (!periodo) {
			throw new ActionError("Período no encontrado", "NOT_FOUND");
		}

		const timeline = await PeriodoContableService.obtenerTimeline(periodoId);

		return {
			periodo,
			timeline,
		};
	},
);

/**
 * @description Obtiene el timeline de eventos de auditoría de un período.
 *
 * @param {string} periodoId - ID del período.
 * @param {AuthenticatedUser} user - Usuario autenticado (inyectado por withAction).
 * @returns {Array} Timeline de eventos de auditoría ordenado cronológicamente.
 */
export const obtenerTimelineAction = withAction(
	async (periodoId: string, user: AuthenticatedUser) => {
			requirePeriodManagementAccess(user, 'consultar el timeline de períodos contables');
		const tenantId = requireTenant(user);

		// Verificar que el período pertenece al tenant
		const periodo = await prisma.periodoContable.findFirst({
			where: { periodoId, tenantId },
			select: { periodoId: true },
		});

		if (!periodo) {
			throw new ActionError("Período no encontrado", "NOT_FOUND");
		}

		const timeline = await PeriodoContableService.obtenerTimeline(periodoId);

		return { timeline };
	},
);

// ── Mutations ─────────────────────────────────────────────────────────────

/**
 * @description Abre un nuevo período contable con validación de solapamiento.
 *
 * El período se crea directamente en estado ABIERTO.
 * Valida que no exista otro período del mismo tipo con fechas solapadas.
 *
 * @param {Object} input - Datos del período a crear.
 * @param {TipoPeriodo} input.tipo - Tipo de período (DIARIO, MENSUAL, TRIMESTRAL, SEMESTRAL, ANUAL).
 * @param {string} input.fechaInicio - Fecha de inicio (ISO string).
 * @param {string} input.fechaFin - Fecha de fin (ISO string).
 * @param {string} [input.observaciones] - Observaciones opcionales.
 * @param {AuthenticatedUser} user - Usuario autenticado (inyectado por withAction).
 * @returns {Object} El período creado.
 */
export const abrirPeriodoAction = withAction(
	async (
		input: z.infer<typeof abrirPeriodoSchema>,
		user: AuthenticatedUser,
	) => {
		const tenantId = requireTenant(user);
		requirePeriodManagementAccess(user, 'abrir períodos contables');
		const parsed = abrirPeriodoSchema.parse(input);

		const fechaInicio = new Date(parsed.fechaInicio);
		const fechaFin = new Date(parsed.fechaFin);

		if (fechaInicio > fechaFin) {
			throw new ActionError(
				"La fecha de inicio no puede ser posterior a la fecha de fin",
				"FECHAS_INVALIDAS",
			);
		}

		// Transacción: período + apertura se crean juntos o nada
		const { periodo } = await prisma.$transaction(async (tx) => {
			await acquireAccountingTenantLock(tx, tenantId);
			if (parsed.periodoAnteriorId) {
				const previous = await tx.periodoContable.findFirst({
					where: { periodoId: parsed.periodoAnteriorId, tenantId },
				});
				const failContinuity = (): never => {
					throw new ActionError(
						"El período anterior debe ser mensual, aprobado y contiguo al nuevo período.",
						"CONTINUIDAD_PERIODO_INVALIDA",
					);
				};
				if (!previous) {
					throw new ActionError("Período anterior no encontrado.", "CONTINUIDAD_PERIODO_INVALIDA");
				}
				if (previous.estado !== EstadoPeriodo.APROBADO ||
					previous.tipo !== TipoPeriodo.MENSUAL || parsed.tipo !== TipoPeriodo.MENSUAL) {
					failContinuity();
				}
				const expectedPreviousStart = new Date(Date.UTC(
					previous.fechaInicio.getUTCFullYear(), previous.fechaInicio.getUTCMonth(), 1,
				));
				const previousLastDay = new Date(Date.UTC(
					previous.fechaFin.getUTCFullYear(), previous.fechaFin.getUTCMonth() + 1, 0,
				));
				const isSupportedPreviousEnd =
					previous.fechaFin.getTime() === previousLastDay.getTime() ||
					previous.fechaFin.getTime() === Date.UTC(
						previousLastDay.getUTCFullYear(), previousLastDay.getUTCMonth(),
						previousLastDay.getUTCDate(), 23, 59, 59, 999,
					);
				const expectedNextStart = new Date(Date.UTC(
					previous.fechaFin.getUTCFullYear(), previous.fechaFin.getUTCMonth() + 1, 1,
				));
				const expectedNextEnd = new Date(Date.UTC(
					expectedNextStart.getUTCFullYear(), expectedNextStart.getUTCMonth() + 1, 0,
					23, 59, 59, 999,
				));
				if (previous.fechaInicio.getTime() !== expectedPreviousStart.getTime() ||
					!isSupportedPreviousEnd ||
					fechaInicio.getTime() !== expectedNextStart.getTime() ||
					fechaFin.getTime() !== expectedNextEnd.getTime()) {
					failContinuity();
				}
			}
			const existing = await tx.periodoContable.findFirst({
				where: {
					tenantId, tipo: parsed.tipo, fechaInicio, fechaFin,
					categoria: parsed.categoria ?? "ORDINARIO",
					modoContable: parsed.modoContable ?? "CAJA",
					observaciones: parsed.observaciones ?? null,
					estado: "ABIERTO",
					apertura: {
						is: { tenantId, detalleJson: {
							path: ["origen"], equals: "RECONSTRUCCION_AUDITADA",
						} },
					},
				},
			});
			if (existing) {
				await AperturaPeriodoService.createAperturaPeriodo(
					existing.periodoId, tenantId, user.userId, tx,
				);
				return { periodo: existing };
			}
			const p = await PeriodoContableService.abrirPeriodo(
				{
					tenantId,
					tipo: parsed.tipo as unknown as TipoPeriodo,
					fechaInicio,
					fechaFin,
					observaciones: parsed.observaciones,
					categoria: parsed.categoria as never,
					modoContable: parsed.modoContable,
				},
				user.userId,
				tx,
			);

			await AperturaPeriodoService.createAperturaPeriodo(
				p.periodoId,
				tenantId,
				user.userId,
				tx,
			);

			await AuditLogService.logStrict({
				accion: "CREATE",
				entidad: "CIERRE_CONTABLE",
				entidadId: p.periodoId,
				usuarioId: user.userId,
				detalles: {
					tipo: parsed.tipo,
					fechaInicio: parsed.fechaInicio,
					fechaFin: parsed.fechaFin,
					accion: "ABRIR",
				},
			}, tx);

			return { periodo: p };
		});

		await invalidateCache(tenantId);
		revalidatePath("/busy/contabilidad/periodos");

		return { periodo };
	},
);

/**
 * @description Cierra un período contable generando un snapshot automático.
 *
 * Flujo: valida transición → valida hijos → cierra período → genera snapshot.
 * Para períodos mensuales o anuales, verifica que no haya hijos abiertos.
 *
 * @param {Object} input - ID del período a cerrar.
 * @param {string} input.periodoId - ID del período.
 * @param {AuthenticatedUser} user - Usuario autenticado (inyectado por withAction).
 * @returns {Object} El período cerrado con snapshot generado.
 */
export const cerrarPeriodoAction = withAction(
	async (
		input: z.infer<typeof cerrarPeriodoSchema>,
		user: AuthenticatedUser,
	) => {
		const tenantId = requireTenant(user);
		requirePeriodManagementAccess(user, 'cerrar períodos contables');
		const parsed = cerrarPeriodoSchema.parse(input);

		// Verificar ownership del tenant
		const periodo = await prisma.periodoContable.findFirst({
			where: { periodoId: parsed.periodoId, tenantId },
		});

		if (!periodo) {
			throw new ActionError("Período no encontrado", "NOT_FOUND");
		}

		// Usar modo contable del período (CAJA | DEVENGO)
		const esAdminTenant = isTenantAdminRole(user.tenantRole);
		if (periodo.tipo === TipoPeriodo.ANUAL && !isFinancialV3CaptureEnabled()) {
			throw new ActionError(
				"La captura financiera v3 no está habilitada para este entorno",
				"CUTOFF_EVIDENCE_UNAVAILABLE",
			);
		}
		let snapshotsCount = 0;
		// Cerrar período y persistir su evidencia en una sola transacción.
		// Managers y admins del tenant auto-aprueban al cerrar.
			const { cerrado } = await prisma.$transaction(async (tx) => {
				await acquireAccountingTenantLock(tx, tenantId);
				const periodoEnTransaccion = await tx.periodoContable.findFirst({
					where: { periodoId: parsed.periodoId, tenantId },
				});
				if (!periodoEnTransaccion) throw new ActionError("Período no encontrado", "NOT_FOUND");
				const pendingOperations = await getPeriodClosePendingCounts(
					tx,
					tenantId,
					periodoEnTransaccion,
				);
				if (
					pendingOperations.ventasSinReconciliar > 0 ||
					pendingOperations.serviciosSinReconciliar > 0 ||
					pendingOperations.gastosSinReconciliar > 0
				) {
					throw new ActionError(
						"No se puede cerrar el período: existen operaciones sin reconciliar o cuya evidencia no permite validar su saldo pendiente.",
						"PERIOD_RECONCILIATION_PENDING",
					);
				}
				let resultadoCierre;

				if (periodoEnTransaccion.tipo === TipoPeriodo.ANUAL) {
					const year = getAccountingYear(periodoEnTransaccion.fechaInicio);
					let collectedResult: Awaited<ReturnType<typeof getReconciledResultForYear>> | undefined;
					let collectedBalance: Awaited<ReturnType<typeof getCurrentBalance>> | undefined;

					const checkpoint = await captureFinancialAuxiliaryCheckpoint({
						tenantId,
						capturedBy: user.userId,
						schemaVersion: 3,
						requestedCutoffAt: getExclusivePeriodCutoff(periodoEnTransaccion.fechaFin),
						client: tx,
						collectEvidence: async (checkpointClient, checkpointCutoffAt) => {
							collectedResult = await getReconciledResultForYear({
								tenantId,
								year,
								cutoffAt: checkpointCutoffAt,
								client: checkpointClient,
							});
							collectedBalance = await getCurrentBalance({
								tenantId,
								asOf: checkpointCutoffAt,
								currentResult: collectedResult.annual.reconciledResult,
								currentResultYear: year,
								client: checkpointClient,
							});
							const auxiliaries = await collectFinancialAuxiliaryEvidence({
								client: checkpointClient,
								tenantId,
								cutoffAt: checkpointCutoffAt,
								functionalCurrency: collectedBalance.functionalCurrency,
							});

							const resultRecord = collectedResult as unknown as Record<string, unknown>;
							const resultCoverage = resultRecord.coverage as
								| { complete?: boolean }
								| undefined;
							const balanceCoverage = collectedBalance.coverage as
								{ complete?: boolean } | undefined;
							const incidents = resultRecord.incidents;
							const estimates = resultRecord.estimates;
							if (
								balanceCoverage?.complete !== true ||
								resultCoverage?.complete === false ||
								(Array.isArray(incidents) && incidents.length > 0) ||
								(Array.isArray(estimates) && estimates.length > 0)
							) {
								throw new ActionError(
									"No existe evidencia canónica completa para capturar el cierre anual",
									"CUTOFF_EVIDENCE_UNAVAILABLE",
								);
							}

							return {
								functionalCurrency: collectedBalance.functionalCurrency,
								balance: collectedBalance,
								result: collectedResult,
								resultThrough: periodoEnTransaccion.fechaFin.toISOString(),
								sourceFingerprints: {
									reconciledPeriods: String(collectedResult.monthly.length),
								},
								appliedFxEvidence: [],
								auxiliaries,
							};
						},
					});

					const checkpointPayload = checkpoint.payload as unknown as
						FinancialAuxiliaryCheckpointPayload;
					const result = (collectedResult ?? checkpointPayload.result) as Awaited<
						ReturnType<typeof getReconciledResultForYear>
					>;
					const balance = (collectedBalance ?? checkpointPayload.balance) as Awaited<
						ReturnType<typeof getCurrentBalance>
					>;
					const checkpointCutoffAt = new Date(checkpointPayload.cutoffAt);
					const checkpointCapturedAt = new Date(checkpointPayload.capturedAt);
					const auxiliaries = checkpointPayload.version === 3
						? checkpointPayload.auxiliaries
						: undefined;
					if (!auxiliaries) {
						throw new ActionError(
							"La evidencia auxiliar v3 no está disponible para el cierre anual",
							"CUTOFF_EVIDENCE_UNAVAILABLE",
						);
					}
					if (!collectedBalance) {
						const verified = await collectFinancialAuxiliaryEvidence({
							client: tx,
							tenantId,
							cutoffAt: checkpointCutoffAt,
							functionalCurrency: checkpointPayload.functionalCurrency,
						});
						if (hashImmutableFinancialEvidence(verified) !==
							hashImmutableFinancialEvidence(auxiliaries)) {
							throw new ActionError(
								"La evidencia auxiliar del checkpoint no coincide con la reconstrucción al corte",
								"CUTOFF_EVIDENCE_UNAVAILABLE",
							);
						}
					}
					const resultRecord = result as unknown as Record<string, unknown>;
					const incidents = Array.isArray(resultRecord.incidents)
						? resultRecord.incidents
						: [];
					const estimates = Array.isArray(resultRecord.estimates)
						? resultRecord.estimates
						: [];
					const cashFlow = resultRecord.annual;
					const annualCashFlow = cashFlow && typeof cashFlow === "object"
						? (cashFlow as Record<string, unknown>).cashFlow
						: undefined;
					if (!annualCashFlow || typeof annualCashFlow !== "object") {
						throw new ActionError(
							"El resultado canónico no contiene flujo de caja auditable",
							"CUTOFF_EVIDENCE_UNAVAILABLE",
						);
					}
					const sourceFingerprints = Object.fromEntries(
						Object.entries(auxiliaries).map(([source, entries]) => [
							source,
							hashImmutableFinancialEvidence(entries),
						]),
					);
					const snapshotPayload = {
						cutoffAt: checkpointCutoffAt,
						capturedAt: checkpointCapturedAt,
						range: {
							gte: periodoEnTransaccion.fechaInicio.toISOString(),
							lt: checkpointCutoffAt.toISOString(),
						},
						functionalCurrency: balance.functionalCurrency,
						canonicalContractVersion: "financial-report.v3",
						balance: balance as unknown as Record<string, unknown>,
						result: result as unknown as Record<string, unknown>,
						cashFlow: annualCashFlow as Record<string, unknown>,
						coverage: {
							balance: balance.coverage,
							result: {
								complete: incidents.length === 0 && estimates.length === 0,
								incidentCount: incidents.length,
								estimateCount: estimates.length,
							},
						},
						provenance: {
							appliedFxEvidence: checkpointPayload.appliedFxEvidence,
							sourceFingerprints,
						},
					};
					let approved: Awaited<ReturnType<typeof approveFinancialSnapshotV3>>;
					try {
						const captured = await captureFinancialSnapshotV3({
							tenantId,
							periodoId: parsed.periodoId,
							version: 1,
							...snapshotPayload,
						}, tx);
						approved = captured.status === "APPROVED"
							? captured
							: await approveFinancialSnapshotV3({
								tenantId,
								snapshotId: captured.snapshotId,
								approvedAt: new Date(),
								approvedBy: user.userId,
							}, tx);
					} catch (error) {
						if (error instanceof ActionError) throw error;
						throw new ActionError(
							"No fue posible aprobar la evidencia financiera v3",
							"FINANCIAL_V3_APPROVAL_FAILED",
						);
					}

					await tx.periodoContable.update({
						where: { periodoId: parsed.periodoId },
						data: {
							resumenJson: approved.resumenJson as unknown as Prisma.InputJsonValue,
							hashIntegridad: approved.hashIntegridad,
						},
					});
					snapshotsCount = 1;
				}

				resultadoCierre = await PeriodoContableService.cerrarPeriodo(
					parsed.periodoId,
					user.userId,
					{ snapshotsCount },
					esAdminTenant,
					tx,
				);

				// Un cierre con auto-aprobación deja el período APROBADO: el
				// cierre formal se genera en la misma transacción, igual que en
				// la aprobación explícita.
				if (resultadoCierre.estado === EstadoPeriodo.APROBADO) {
					await generarAsientoCierre(tx, {
						periodoId: parsed.periodoId,
						tenantId,
						actorId: user.userId,
					});
				}

				return { cerrado: resultadoCierre };
			}, { isolationLevel: "Serializable" });

		AuditLogService.log({
			accion: "UPDATE",
			entidad: "CIERRE_CONTABLE",
			entidadId: parsed.periodoId,
			usuarioId: user.userId,
			detalles: { accion: "CERRAR", snapshotsCount },
		}).catch((err) => console.error("[AuditLog] Error logging cerrar periodo:", err));

		// Invalidar caché del guard
		await invalidateCache(tenantId);

		revalidatePath("/busy/contabilidad/periodos");

		return {
			periodo: cerrado,
			snapshots: snapshotsCount,
		};
	},
);

/**
 * @description Reabre un período APROBADO con motivo obligatorio.
 *
 * Requiere un motivo de al menos 10 caracteres para trazabilidad.
 * Transición: APROBADO → REABIERTO.
 *
 * @param {Object} input - ID del período y motivo de reapertura.
 * @param {string} input.periodoId - ID del período.
 * @param {string} input.motivo - Motivo de reapertura (mínimo 10 caracteres).
 * @param {AuthenticatedUser} user - Usuario autenticado (inyectado por withAction).
 * @returns {Object} El período reabierto.
 */
export const reabrirPeriodoAction = withAction(
	async (
		input: z.infer<typeof reabrirPeriodoSchema>,
		user: AuthenticatedUser,
	) => {
		const tenantId = requireTenant(user);
		requirePeriodManagementAccess(user, 'reabrir períodos contables');
		const parsed = reabrirPeriodoSchema.parse(input);

		// Verificar ownership del tenant
		const periodo = await prisma.periodoContable.findFirst({
			where: { periodoId: parsed.periodoId, tenantId },
		});

		if (!periodo) {
			throw new ActionError("Período no encontrado", "NOT_FOUND");
		}

		const reabierto = await prisma.$transaction(async (tx) => {
			await acquireAccountingTenantLock(tx, tenantId);
			return PeriodoContableService.reabrirPeriodo(
				parsed.periodoId,
				user.userId,
				parsed.motivo,
				tx,
			);
		});

		AuditLogService.log({
			accion: "UPDATE",
			entidad: "CIERRE_CONTABLE",
			entidadId: parsed.periodoId,
			usuarioId: user.userId,
			detalles: { accion: "REABRIR", motivo: parsed.motivo },
		}).catch((err) => console.error("[AuditLog] Error logging reopen periodo:", err));

		// Invalidar caché del guard
		await invalidateCache(tenantId);

		revalidatePath("/busy/contabilidad/periodos");

		return { periodo: reabierto };
	},
);

/**
 * @description Aprueba un período CERRADO.
 *
 * Transición: CERRADO → APROBADO.
 * Esta acción es irreversible excepto vía reapertura con motivo.
 *
 * @param {Object} input - ID del período a aprobar.
 * @param {string} input.periodoId - ID del período.
 * @param {AuthenticatedUser} user - Usuario autenticado (inyectado por withAction).
 * @returns {Object} El período aprobado.
 */
export const aprobarPeriodoAction = withAction(
	async (
		input: z.infer<typeof aprobarPeriodoSchema>,
		user: AuthenticatedUser,
	) => {
		const tenantId = requireTenant(user);
		requirePeriodManagementAccess(user, 'aprobar períodos contables');
		const parsed = aprobarPeriodoSchema.parse(input);

		// Verificar ownership del tenant
		const periodo = await prisma.periodoContable.findFirst({
			where: { periodoId: parsed.periodoId, tenantId },
		});

		if (!periodo) {
			throw new ActionError("Período no encontrado", "NOT_FOUND");
		}

		// Aprobación y cierre formal en la misma transacción: el período no
		// queda aprobado sin el asiento que vacía sus cuentas de resultado.
		const aprobado = await prisma.$transaction(async (tx) => {
			await acquireAccountingTenantLock(tx, tenantId);
			const p = await PeriodoContableService.aprobarPeriodo(
				parsed.periodoId,
				user.userId,
				tx,
			);
			await generarAsientoCierre(tx, {
				periodoId: parsed.periodoId,
				tenantId,
				actorId: user.userId,
			});
			return p;
		});

		AuditLogService.log({
			accion: "UPDATE",
			entidad: "CIERRE_CONTABLE",
			entidadId: parsed.periodoId,
			usuarioId: user.userId,
			detalles: { accion: "APROBAR" },
		}).catch((err) => console.error("[AuditLog] Error logging approve periodo:", err));

		revalidatePath("/busy/contabilidad/periodos");

		return { periodo: aprobado };
	},
);

// ── Dashboard ──────────────────────────────────────────────────────────────

/**
 * @description Retorna estadísticas agregadas para el dashboard de períodos.
 *
 * Incluye: conteo por estado, períodos listos para cerrar, períodos con issues,
 * y timeline de eventos recientes.
 *
 * @param {AuthenticatedUser} user - Usuario autenticado.
 * @returns {Object} Dashboard stats.
 */
export const obtenerDashboardPeriodosAction = withAction(
	async (_input: Record<string, never> = {}, user: AuthenticatedUser) => {
			requirePeriodManagementAccess(user, 'consultar períodos contables');
		const tenantId = requireTenant(user);

		// 1. Conteo por estado
		const periodos = await prisma.periodoContable.findMany({
			where: { tenantId },
			select: {
				periodoId: true,
				tipo: true,
				codigo: true,
				estado: true,
				fechaInicio: true,
				fechaFin: true,
				hashIntegridad: true,
				periodoPadreId: true,
				cerradoPor: true,
				aprobadoPor: true,
				createdAt: true,
				_count: { select: { subperiodos: true } },
			},
			orderBy: { fechaInicio: "desc" },
		});

		const conteoPorEstado: Record<string, number> = {};
		for (const p of periodos) {
			const estado = p.estado as string;
			conteoPorEstado[estado] = (conteoPorEstado[estado] ?? 0) + 1;
		}

		// 2. Períodos listos para cerrar (ABIERTO/REABIERTO sin blockers)
		const listosParaCerrar = periodos.filter((p) => {
			const estado = p.estado as string;
			if (estado !== "ABIERTO" && estado !== "REABIERTO") return false;

			// Sin blockers: tiene hash si está listo para cerrar
			const blockers: string[] = [];
			if (!p.hashIntegridad) blockers.push("Sin hash de integridad");

			return blockers.length === 0;
		});

		// 3. Períodos con issues (sin hash estando CERRADO/APROBADO)
		const periodosConIssues = periodos.filter((p) => {
			const estado = p.estado as string;
			if (estado !== "CERRADO" && estado !== "APROBADO") return false;
			return !p.hashIntegridad;
		});

		// 4. Timeline de eventos recientes (últimos 10 cierres/aprobaciones)
		const eventosRecientes = await prisma.auditoriaPeriodo.findMany({
			where: {
				tenantId,
				evento: {
					in: ["CIERRE", "APROBACION", "APERTURA", "REAPERTURA"] as never[],
				},
			},
			orderBy: { timestamp: "desc" },
			take: 10,
			select: {
				auditoriaId: true,
				evento: true,
				actor: true,
				timestamp: true,
				motivo: true,
				periodoId: true,
			},
		});

		return {
			stats: {
				total: periodos.length,
				porEstado: conteoPorEstado,
				listosParaCerrar: listosParaCerrar.length,
				conIssues: periodosConIssues.length,
			},
			periodos,
			eventosRecientes: eventosRecientes.map((e) => ({
				...e,
				timestamp: e.timestamp.toISOString(),
			})),
		};
	},
);

/**
 * @description Integra todos los arqueos de caja de un período contable.
 * Recorre los arqueos no contabilizados dentro del rango del período,
 * los acumula y actualiza AperturaPeriodo.detalleJson.
 *
 * @param {string} periodoId - ID del período contable
 * @param {AuthenticatedUser} user - Usuario autenticado
 * @returns {Promise<{ arqueosIntegrados: number }>}
 * @throws {ActionError} Si el período no existe o no pertenece al tenant
 */
export const integrarArqueosEnPeriodoAction = withAction(
	async (periodoId: string, user: AuthenticatedUser) => {
		requirePeriodManagementAccess(user, 'integrar arqueos en períodos contables');
		const tenantId = requireTenant(user);

		return prisma.$transaction(async (tx) => {
			await acquireAccountingTenantLock(tx, tenantId);
			const periodo = await tx.periodoContable.findFirst({
				where: { periodoId, tenantId },
				include: { apertura: true },
			});
			if (!periodo) throw new ActionError("Período no encontrado", "NOT_FOUND");
			if (!WRITABLE_STATES.includes(periodo.estado as EstadoPeriodo)) {
				throw new ActionError("El período no permite escrituras contables", "PERIODO_BLOQUEADO");
			}

			await PeriodoContableService.assertJerarquiaWritable(tx, periodo);

			// Los arqueos de turnos abiertos todavía pueden cambiar. Sólo integrar
			// evidencia de turnos cerrados y pertenecientes al mismo tenant.
			const arqueos = await tx.arqueoCaja.findMany({
				where: {
					tenantId,
					createdAt: { gte: periodo.fechaInicio, lte: periodo.fechaFin },
					contabilizado: false,
					turno: { tenantId, estado: "CERRADO" },
				},
				orderBy: [{ createdAt: "asc" }, { id: "asc" }],
			});
			if (arqueos.length === 0) return { arqueosIntegrados: 0 };

			if (!periodo.apertura || periodo.apertura.tenantId !== tenantId) {
				throw new ActionError(
					"No se pueden integrar arqueos sin una apertura contable existente y verificable. Revise los saldos iniciales antes de reintentar.",
					"APERTURA_SALDOS_NO_VERIFICABLES",
				);
			}

			const anterior = periodo.apertura.detalleJson ?? {};
			if (typeof anterior !== "object" || Array.isArray(anterior) ||
				(anterior.arqueos !== undefined && !Array.isArray(anterior.arqueos))) {
				throw new ActionError("Detalle de apertura no verificable", "APERTURA_SALDOS_NO_VERIFICABLES");
			}
			const historicos = anterior.arqueos ?? [];
			const porId = new Map<string, Prisma.JsonObject>();
			for (const a of historicos) {
				if (!a || typeof a !== "object" || Array.isArray(a) || typeof a.arqueoId !== "string" || porId.has(a.arqueoId)) {
					throw new ActionError("Historial de arqueos no verificable", "APERTURA_SALDOS_NO_VERIFICABLES");
				}
				porId.set(a.arqueoId, a);
			}
			const detalle = {
				...anterior,
				arqueos: [...historicos],
				ventasPorMetodoPago: {} as Record<string, number>,
			};
			for (const a of arqueos) {
				const evidencia = {
					arqueoId: a.id,
					puntoDeVentaId: a.puntoDeVentaId,
					totalEfectivoCup: a.totalEfectivoCup,
					totalEfectivoUsd: a.totalEfectivoUsd,
					totalTarjeta: a.totalTarjeta,
					totalTransferencia: a.totalTransferencia,
					totalCredito: a.totalCredito,
					diferenciaCup: a.diferenciaCup,
					diferenciaUsd: a.diferenciaUsd,
				};
				const previo = porId.get(a.id);
				if (previo) {
					// Un fallo histórico pudo persistir el detalle sin confirmar la marca.
					// Sólo completar ese claim si la evidencia coincide; nunca sobrescribirla.
					if (Object.entries(evidencia).some(([key, value]) => previo[key] !== value)) {
						throw new ActionError("El arqueo ya tiene evidencia distinta", "APERTURA_SALDOS_NO_VERIFICABLES");
					}
				} else {
					detalle.arqueos.push(evidencia);
				}
			}

			// Recalcular el agregado completo, no sumar de nuevo lotes previos.
			const ventasPeriodo = await tx.venta.findMany({
				where: {
					tenantId,
					createdAt: { gte: periodo.fechaInicio, lte: periodo.fechaFin },
					metodoPago: { not: null },
					deletedAt: null,
					estado: { notIn: ["PEDIDO", "ANULADA"] },
				},
				select: { metodoPago: true, total: true },
			});
			for (const v of ventasPeriodo) {
				const mp = v.metodoPago?.toLowerCase() ?? "sin_dato";
				detalle.ventasPorMetodoPago[mp] = (detalle.ventasPorMetodoPago[mp] ?? 0) + (v.total ?? 0);
			}

			await tx.aperturaPeriodo.update({
				where: { periodoId, tenantId },
				data: { detalleJson: detalle as Prisma.InputJsonValue },
			});
			const claim = await tx.arqueoCaja.updateMany({
				where: { tenantId, contabilizado: false, id: { in: arqueos.map((a) => a.id) } },
				data: { contabilizado: true },
			});
			if (claim.count !== arqueos.length) {
				throw new ActionError("Los arqueos cambiaron durante la integración", "CONFLICT");
			}
			return { arqueosIntegrados: claim.count };
		});
	},
);

// ── Cuadre para cierre de período ────────────────────────────────────────

const obtenerCuadreSchema = z.object({
	periodoId: z.string().min(1),
	pageVentas: z.number().int().positive().default(1),
	pageOperaciones: z.number().int().positive().default(1),
	pageSize: z.number().int().positive().max(50).default(20),
	filtroOperacion: z
		.enum(["todas", "venta", "servicio", "gasto", "transferencia", "ajuste"])
		.default("todas"),
});

/**
 * @description Obtiene el cuadre completo de un período para la pantalla de cierre.
 *
 * Retorna balance (saldos por cuenta con variación), ventas vs reconciliado
 * (operación por operación), resumen diario (agregado por día) y operaciones
 * del período. Los datos reflejan el estado en vivo de la base de datos.
 *
 * @param {Object} input - Parámetros de consulta.
 * @param {string} input.periodoId - ID del período.
 * @param {number} [input.pageVentas=1] - Página de ventas.
 * @param {number} [input.pageOperaciones=1] - Página de operaciones.
 * @param {number} [input.pageSize=20] - Items por página.
 * @param {string} [input.filtroOperacion="todas"] - Filtro por tipo.
 * @param {AuthenticatedUser} user - Usuario autenticado (inyectado por withAction).
 * @returns {Promise<Object>} Cuadre completo del período.
 */
export const obtenerCuadrePeriodoAction = withAction(
	async (
		input: z.infer<typeof obtenerCuadreSchema>,
		user: AuthenticatedUser,
	) => {
			requirePeriodManagementAccess(user, 'consultar el cuadre de períodos contables');
		const tenantId = requireTenant(user);
		const parsed = obtenerCuadreSchema.parse(input);

		const periodo = await prisma.periodoContable.findFirst({
			where: { periodoId: parsed.periodoId, tenantId },
		});

		if (!periodo) {
			throw new ActionError("Período no encontrado", "NOT_FOUND");
		}

		if (periodo.estado !== "ABIERTO" && periodo.estado !== "REABIERTO") {
			throw new ActionError(
				"El período debe estar abierto para ver el cuadre",
				"INVALID_STATE",
			);
		}

		const modoContable = periodo.modoContable ?? "CAJA";
		const rango = { gte: periodo.fechaInicio, lte: periodo.fechaFin };

		// Debug: ejecutar cada query por separado para identificar cuál falla
		let balance, ventasVsReconciliado, resumenDiario, operaciones;
		try {
			balance = await obtenerBalanceConVariacion(tenantId, rango, modoContable);
		} catch (e) {
			console.error("[cuadre] FAILED obtenerBalanceConVariacion:", e);
			throw e;
		}
		try {
			ventasVsReconciliado = await obtenerVentasVsReconciliado(
				tenantId,
				rango,
				modoContable,
				parsed.pageVentas,
				parsed.pageSize,
			);
		} catch (e) {
			console.error("[cuadre] FAILED obtenerVentasVsReconciliado:", e);
			throw e;
		}
		try {
			resumenDiario = await obtenerResumenDiario(tenantId, rango, modoContable);
		} catch (e) {
			console.error("[cuadre] FAILED obtenerResumenDiario:", e);
			throw e;
		}
		try {
			operaciones = await obtenerOperacionesPeriodo(
				tenantId,
				rango,
				modoContable,
				parsed.pageOperaciones,
				parsed.pageSize,
				parsed.filtroOperacion,
			);
		} catch (e) {
			console.error("[cuadre] FAILED obtenerOperacionesPeriodo:", e);
			throw e;
		}

		return {
			periodo: {
				periodoId: periodo.periodoId,
				codigo: periodo.codigo,
				tipo: periodo.tipo,
				estado: periodo.estado,
				modoContable: periodo.modoContable,
				fechaInicio: periodo.fechaInicio.toISOString(),
				fechaFin: periodo.fechaFin.toISOString(),
				abiertoPorId: periodo.abiertoPorId,
				fechaApertura: periodo.fechaApertura?.toISOString() ?? null,
			},
			balance,
			ventasVsReconciliado,
			resumenDiario,
			operaciones,
		};
	},
);

const obtenerOperacionesDiaSchema = z.object({
	periodoId: z.string().min(1),
	fecha: z.string().min(10), // YYYY-MM-DD
});

/**
 * @description Obtiene las operaciones detalladas de un día específico dentro de un período.
 * Usado por el tab de Resumen Diario para lazy loading al expandir un día.
 *
 * @param {Object} input - { periodoId, fecha }.
 * @param {AuthenticatedUser} user - Usuario autenticado.
 * @returns {Promise<OperacionItem[]>} Operaciones del día.
 */
export const obtenerOperacionesDiaAction = withAction(
	async (
		input: z.infer<typeof obtenerOperacionesDiaSchema>,
		user: AuthenticatedUser,
	) => {
			requirePeriodManagementAccess(user, 'consultar operaciones de períodos contables');
		const tenantId = requireTenant(user);
		const parsed = obtenerOperacionesDiaSchema.parse(input);

		const periodo = await prisma.periodoContable.findFirst({
			where: { periodoId: parsed.periodoId, tenantId },
		});
		if (!periodo) {
			throw new ActionError("Período no encontrado", "NOT_FOUND");
		}

		const modoContable = periodo.modoContable ?? "CAJA";
		const inicio = new Date(`${parsed.fecha}T00:00:00.000Z`);
		const fin = new Date(`${parsed.fecha}T23:59:59.999Z`);
		const rango = { gte: inicio, lte: fin };

		const result = await obtenerOperacionesPeriodo(
			tenantId,
			rango,
			modoContable,
			1,
			500,
			"todas",
		);

		return result.items;
	},
);

type PeriodCloseReconciliationRow = {
	estado?: string | null;
	fechaReconciliacion: Date | string;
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
};

/**
 * @description Resolves reconciliation rows only when their conversion evidence is valid in CUP.
 * @param {PeriodCloseReconciliationRow[]} rows - Applied reconciliations for one transaction.
 * @returns {number | null} Verified amount in CUP, or null if the currency/evidence is ambiguous.
 */
function getVerifiedReconciledAmountInCup(
	rows: PeriodCloseReconciliationRow[],
): number | null {
	let total = 0;
	for (const row of rows) {
		if (row.functionalCurrency?.trim().toUpperCase() !== "CUP") return null;
		const amount = resolveAppliedReconciliationAmount(row);
		if (amount == null || amount <= 0) return null;
		total += amount;
	}
	return total;
}

/**
 * @description Determines whether an operation is safe to pass at period close.
 * @param {Object} input - Operation amount, reconciliation evidence, and directly linked debt.
 * @returns {boolean} True when the operation is fully reconciled or a verified debt explains it.
 */
function isPeriodCloseOperationResolved(input: {
	tenantId: string;
	amount: unknown;
	reconciliations: PeriodCloseReconciliationRow[];
	debt: {
		tenantId: string;
		state: string;
		amount: unknown;
		paidAmount: unknown;
		linkedDirectly: boolean;
	} | null;
}): boolean {
	const reconciledAmount = input.reconciliations.length === 0
		? 0
		: getVerifiedReconciledAmountInCup(input.reconciliations);
	if (
		reconciledAmount != null &&
		isReconciledAmountComplete(input.amount, [reconciledAmount])
	) {
		return true;
	}
	return isPermittedOpenDebtForClose({
		operationTenantId: input.tenantId,
		operationAmount: input.amount,
		debt: input.debt
			? { ...input.debt, reconciledAmount: reconciledAmount ?? Number.NaN }
			: null,
	});
}

type PeriodCloseClient = Pick<
	PrismaTypes.TransactionClient,
	"venta" | "ventaServicios" | "gastosDE" | "gastoCompra" | "reconciliacionGasto" | "compraServicio"
>;

/**
 * @description Counts close blockers while allowing only fully evidenced open receivables/payables.
 * @param {PeriodCloseClient} db - Prisma client or transaction client used for a consistent read.
 * @param {string} tenantId - Tenant whose period is being closed.
 * @param {{ fechaInicio: Date; fechaFin: Date }} periodo - Period date range.
 * @returns {Promise<{ ventasSinReconciliar: number; serviciosSinReconciliar: number; gastosSinReconciliar: number }>}
 */
async function getPeriodClosePendingCounts(
	db: PeriodCloseClient,
	tenantId: string,
	periodo: { fechaInicio: Date; fechaFin: Date },
): Promise<{
	ventasSinReconciliar: number;
	serviciosSinReconciliar: number;
	gastosSinReconciliar: number;
}> {
	const rango = { gte: periodo.fechaInicio, lte: periodo.fechaFin };
	const reconciliationSelect = {
		fechaReconciliacion: true,
		monto: true,
		montoConvertido: true,
		moneda: true,
		functionalCurrency: true,
		tasaCambio: true,
		rateEffectiveAt: true,
		fxProvenanceKind: true,
		fxProvenanceSource: true,
		fxCatalogRateId: true,
		fxEvidenceFingerprint: true,
		fxEvidenceVersion: true,
	} as const;
	const gastoReconciliationSelect = { ...reconciliationSelect, estado: true } as const;
	const [ventas, servicios, gastosDE, gastosCompra] = await Promise.all([
		db.venta.findMany({
			where: { tenantId, createdAt: rango, deletedAt: null },
			select: {
				tenantId: true,
				total: true,
				VentaServicios: {
					select: {
						tenantId: true,
						ventaServicioId: true,
						total: true,
						cuentaPorCobrar: {
							select: {
								id: true,
								tenantId: true,
								ventaServicioId: true,
								estado: true,
								montoDeuda: true,
								montoPagado: true,
								monedaOriginal: true,
								monedaFuncional: true,
								montoDeudaFuncional: true,
								montoPagadoFuncional: true,
								fechaVencimiento: true,
							},
						},
					},
				},
				reconciliaciones: {
					where: { tenantId },
					select: reconciliationSelect,
				},
				factura: {
					select: {
						idFactura: true,
						tenantId: true,
						total: true,
						cuentaPorCobrar: {
							select: {
								id: true,
							tenantId: true,
							facturaId: true,
							estado: true,
							montoDeuda: true,
							montoPagado: true,
							monedaOriginal: true,
							monedaFuncional: true,
							montoDeudaFuncional: true,
							montoPagadoFuncional: true,
							fechaVencimiento: true,
						},
						},
					},
				},
			},
		}),
		db.ventaServicios.findMany({
			where: { tenantId, createdAt: rango },
			select: {
				tenantId: true,
				ventaServicioId: true,
				total: true,
				moneda: true,
				reconciliaciones: {
					where: { tenantId },
					select: reconciliationSelect,
				},
				cuentaPorCobrar: {
					select: {
						id: true,
						tenantId: true,
						ventaServicioId: true,
						estado: true,
						montoDeuda: true,
						montoPagado: true,
						monedaOriginal: true,
						monedaFuncional: true,
						montoDeudaFuncional: true,
						montoPagadoFuncional: true,
						fechaVencimiento: true,
					},
				},
				factura: {
					select: {
						idFactura: true,
						tenantId: true,
						total: true,
						cuentaPorCobrar: {
							select: {
								id: true,
								tenantId: true,
								facturaId: true,
								estado: true,
								montoDeuda: true,
								montoPagado: true,
								monedaOriginal: true,
								monedaFuncional: true,
								montoDeudaFuncional: true,
								montoPagadoFuncional: true,
								fechaVencimiento: true,
							},
						},
					},
				},
			},
		}),
		db.gastosDE.findMany({
			where: { tenantId, createdAt: rango },
			select: {
				tenantId: true,
				gastosDEId: true,
				monto: true,
				isPagado: true,
				reconciliaciones: {
					where: { tenantId },
					select: gastoReconciliationSelect,
				},
				cuentaPorPagar: {
					select: {
						cuentaPorPagarId: true,
						tenantId: true,
						gastosDEId: true,
						estado: true,
						montoDeuda: true,
						montoPagado: true,
						saldoPendiente: true,
						moneda: true,
						deletedAt: true,
					},
				},
			},
		}),
		db.gastoCompra.findMany({
			where: { tenantId, createdAt: rango, deletedAt: null },
			select: {
				tenantId: true,
				gastoCompraId: true,
				total: true,
				reconciliaciones: {
					where: { tenantId },
					select: gastoReconciliationSelect,
				},
				cuentaPorPagar: {
					select: {
						cuentaPorPagarId: true,
						tenantId: true,
						gastoCompraId: true,
						estado: true,
						montoDeuda: true,
						montoPagado: true,
						saldoPendiente: true,
						moneda: true,
						deletedAt: true,
					},
				},
			},
		}),
	]);

	const closeAppliedExpenseStates = new Set(["PAGADA", "PAGADO", "POSTED", "PARCIAL"]);
	const isUnresolved = (operation: {
		tenantId: string;
		amount: unknown;
		reconciliations: PeriodCloseReconciliationRow[];
		sourceCurrency?: unknown;
		requiresCupSource?: boolean;
		requiresAppliedReconciliations?: boolean;
		debt: {
			tenantId: string;
			state: string;
			amount: unknown;
			paidAmount: unknown;
			linkedDirectly: boolean;
		} | null;
	}) => {
		const reconciliationsAtCutoff = getPeriodCloseReconciliationsAtCutoff(
			operation.reconciliations,
			periodo.fechaFin,
		);
		if (!reconciliationsAtCutoff) return true;
		if (
			operation.requiresAppliedReconciliations &&
			reconciliationsAtCutoff.some((row) => !closeAppliedExpenseStates.has(row.estado ?? ""))
		) return true;
		if (
			operation.requiresCupSource &&
			(typeof operation.sourceCurrency !== "string" ||
				operation.sourceCurrency.trim().toUpperCase() !== "CUP")
		) return true;
		const futureSettlements = operation.reconciliations.filter((row) => {
			const date = row.fechaReconciliacion instanceof Date
				? row.fechaReconciliacion
				: new Date(row.fechaReconciliacion);
			return date > periodo.fechaFin &&
				(!operation.requiresAppliedReconciliations || closeAppliedExpenseStates.has(row.estado ?? ""));
		});
		const reconciledAmountAtCutoff = reconciliationsAtCutoff.length === 0
			? 0
			: getVerifiedReconciledAmountInCup(reconciliationsAtCutoff);
		const verifiedFutureSettlementAmount = futureSettlements.length === 0
			? 0
			: getVerifiedReconciledAmountInCup(futureSettlements);
		const currentPaidAmount = Number(operation.debt?.paidAmount);
		const supportedDebtState = ["PENDIENTE", "PARCIAL", "PAGADA"].includes(
			operation.debt?.state ?? "",
		);
		const amountSnapshotMatchesEvidence = reconciledAmountAtCutoff !== null &&
			Number.isFinite(currentPaidAmount) &&
			verifiedFutureSettlementAmount !== null &&
			Math.abs(
				currentPaidAmount - reconciledAmountAtCutoff - verifiedFutureSettlementAmount,
			) <= 0.01;
		const debtAmount = Number(operation.debt?.amount);
		const historicalDebt = operation.debt
			? {
				...operation.debt,
				state: !supportedDebtState || operation.debt.state === "ANULADA" ||
					!Number.isFinite(debtAmount) || debtAmount <= 0 ||
					reconciledAmountAtCutoff === null || reconciledAmountAtCutoff > debtAmount + 0.01
					? "UNKNOWN"
					: reconciledAmountAtCutoff <= 0.01
						? "PENDIENTE"
						: reconciledAmountAtCutoff < debtAmount - 0.01
							? "PARCIAL"
							: "PAGADA",
				paidAmount: amountSnapshotMatchesEvidence ? reconciledAmountAtCutoff : Number.NaN,
				linkedDirectly: operation.debt.linkedDirectly && amountSnapshotMatchesEvidence &&
					operation.debt.state !== "ANULADA",
				reconciledAmount: reconciledAmountAtCutoff ?? Number.NaN,
			}
			: null;
		return !isPeriodCloseOperationResolved({
			tenantId: operation.tenantId,
			amount: operation.amount,
			reconciliations: reconciliationsAtCutoff,
			debt: historicalDebt,
		});
	};

	const ventasSinReconciliar = ventas.filter((venta) => {
		const factura = venta.factura;
		const invoiceDebt = factura?.cuentaPorCobrar;
		const serviceDebts = venta.VentaServicios
			.map((servicio) => servicio.cuentaPorCobrar)
			.filter((debt) => debt !== null);
		const debtCandidates = [
			...(invoiceDebt ? [invoiceDebt] : []),
			...serviceDebts,
		];
		const cuenta = debtCandidates.length === 1 ? debtCandidates[0] : null;
		const invoiceLinked = Boolean(
			cuenta && invoiceDebt && cuenta.id === invoiceDebt.id && factura &&
			factura.tenantId === tenantId && invoiceDebt.facturaId === factura.idFactura &&
			Math.abs(Number(factura.total) - Number(venta.total)) <= 0.01,
		);
		const serviceLinked = Boolean(
			cuenta && serviceDebts.length === 1 &&
			venta.VentaServicios.some((servicio) =>
				servicio.cuentaPorCobrar?.id === cuenta.id &&
				servicio.tenantId === tenantId &&
				servicio.cuentaPorCobrar.tenantId === tenantId &&
				servicio.cuentaPorCobrar.ventaServicioId === servicio.ventaServicioId &&
				Math.abs(Number(servicio.total) - Number(venta.total)) <= 0.01,
			),
		);
		const directlyLinked = Boolean(
			cuenta && cuenta.tenantId === tenantId && (invoiceLinked || serviceLinked) &&
			(!cuenta.monedaOriginal || cuenta.monedaOriginal.toUpperCase() === "CUP") &&
			(!cuenta.monedaFuncional || cuenta.monedaFuncional.toUpperCase() === "CUP"),
		);
		return isUnresolved({
			tenantId: venta.tenantId,
			amount: venta.total,
			reconciliations: venta.reconciliaciones,
			debt: cuenta
				? {
					tenantId: cuenta.tenantId,
					state: String(cuenta.estado),
					amount: cuenta.montoDeuda,
					paidAmount: cuenta.montoPagado,
					linkedDirectly: directlyLinked,
				}
				: null,
		});
	});
	const serviciosSinReconciliar = servicios.filter((servicio) => {
		const directDebt = servicio.cuentaPorCobrar;
		const invoiceDebt = servicio.factura?.cuentaPorCobrar;
		const cuenta = directDebt ?? invoiceDebt;
		const factura = servicio.factura;
		const conflictingDebtLinks = Boolean(
			directDebt && invoiceDebt && directDebt.id !== invoiceDebt.id,
		);
		const directlyLinked = Boolean(
			cuenta && !conflictingDebtLinks && cuenta.tenantId === tenantId &&
			((directDebt && directDebt.ventaServicioId === servicio.ventaServicioId) ||
				(invoiceDebt && factura?.tenantId === tenantId &&
					invoiceDebt.facturaId === factura.idFactura &&
					Math.abs(Number(factura.total) - Number(servicio.total)) <= 0.01)) &&
			(!cuenta.monedaOriginal || cuenta.monedaOriginal.toUpperCase() === "CUP") &&
			(!cuenta.monedaFuncional || cuenta.monedaFuncional.toUpperCase() === "CUP"),
		);
		return isUnresolved({
			tenantId: servicio.tenantId,
			amount: servicio.total,
			reconciliations: servicio.reconciliaciones,
			sourceCurrency: servicio.moneda,
			requiresCupSource: true,
			debt: cuenta
				? {
					tenantId: cuenta.tenantId,
					state: String(cuenta.estado),
					amount: cuenta.montoDeuda,
					paidAmount: cuenta.montoPagado,
					linkedDirectly: directlyLinked,
				}
				: null,
		});
	});
	const gastosDESinReconciliar = gastosDE.filter((gasto) => {
		const cuenta = gasto.cuentaPorPagar;
		const directlyLinked = Boolean(
			cuenta && cuenta.tenantId === tenantId && cuenta.gastosDEId === gasto.gastosDEId &&
			!cuenta.deletedAt && cuenta.moneda.toUpperCase() === "CUP" &&
			Math.abs(
				Number(cuenta.saldoPendiente) -
					(Number(cuenta.montoDeuda) - Number(cuenta.montoPagado)),
			) <= 0.01 &&
			(!gasto.isPagado || gasto.isPagado.toUpperCase() === "NO" ||
				gasto.reconciliaciones.some((row) => {
					const date = row.fechaReconciliacion instanceof Date
						? row.fechaReconciliacion
						: new Date(row.fechaReconciliacion);
					return date > periodo.fechaFin && closeAppliedExpenseStates.has(row.estado ?? "");
				})),
		);
		return isUnresolved({
			tenantId: gasto.tenantId,
			amount: gasto.monto,
			reconciliations: gasto.reconciliaciones,
			requiresAppliedReconciliations: true,
			debt: cuenta
				? {
					tenantId: cuenta.tenantId,
					state: String(cuenta.estado),
					amount: cuenta.montoDeuda,
					paidAmount: cuenta.montoPagado,
					linkedDirectly: directlyLinked,
				}
				: null,
		});
	});
	const gastosCompraSinReconciliar = gastosCompra.filter((gasto) => {
		const cuenta = gasto.cuentaPorPagar;
		const directlyLinked = Boolean(
			cuenta && cuenta.tenantId === tenantId && cuenta.gastoCompraId === gasto.gastoCompraId &&
			!cuenta.deletedAt && cuenta.moneda.toUpperCase() === "CUP" &&
			Math.abs(
				Number(cuenta.saldoPendiente) -
					(Number(cuenta.montoDeuda) - Number(cuenta.montoPagado)),
			) <= 0.01,
		);
		return isUnresolved({
			tenantId: gasto.tenantId,
			amount: gasto.total,
			reconciliations: gasto.reconciliaciones,
			requiresAppliedReconciliations: true,
			debt: cuenta
				? {
					tenantId: cuenta.tenantId,
					state: String(cuenta.estado),
					amount: cuenta.montoDeuda,
					paidAmount: cuenta.montoPagado,
					linkedDirectly: directlyLinked,
				}
				: null,
		});
	});

	const [comprasServicio, ventasServicioCosto] = await Promise.all([
		db.compraServicio.findMany({
			where: { tenantId, createdAt: rango },
			select: { tenantId: true, compraServicioId: true, total: true, moneda: true },
		}),
		db.ventaServicios.findMany({
			where: { tenantId, createdAt: rango, costo: { gt: 0 } },
			select: {
				tenantId: true,
				ventaServicioId: true,
				costo: true,
				cantidad: true,
				moneda: true,
			},
		}),
	]);
	const [reconciliacionesCompraServicio, reconciliacionesVentaServicio] = await Promise.all([
		db.reconciliacionGasto.findMany({
			where: {
				tenantId,
				tipoGasto: "servicio",
				fechaReconciliacion: rango,
				referenciaId: { in: comprasServicio.map((row) => row.compraServicioId) },
			},
			select: {
				tenantId: true, tipoGasto: true, referenciaId: true, estado: true,
				...reconciliationSelect,
			},
		}),
		db.reconciliacionGasto.findMany({
			where: {
				tenantId,
				tipoGasto: "venta_servicio",
				fechaReconciliacion: rango,
				referenciaId: { in: ventasServicioCosto.map((row) => row.ventaServicioId) },
			},
			select: {
				tenantId: true, tipoGasto: true, referenciaId: true, estado: true,
				...reconciliationSelect,
			},
		}),
	]);
	const appliedExpenseStates = new Set(["PAGADA", "PAGADO", "POSTED", "PARCIAL"]);
	/**
	 * @description Counts service costs not covered by exact, verified same-currency payments.
	 * @param {Array<{ tenantId: string; id: string; amount: unknown; currency: string | null }>} operations - Costs in the period.
	 * @param {"servicio" | "venta_servicio"} type - Reconciliation subtype that must match.
	 * @param {typeof reconciliacionesCompraServicio} rows - Persisted reconciliation evidence.
	 * @returns {number} Number of costs whose full payment evidence cannot be verified.
	 */
	const countUnverifiedCost = (
		operations: Array<{
			tenantId: string;
			id: string;
			amount: unknown;
			currency: string | null;
		}>,
		type: "servicio" | "venta_servicio",
		rows: typeof reconciliacionesCompraServicio,
	) => operations.filter((operation) => {
		if (operation.tenantId !== tenantId || operation.currency?.toUpperCase() !== "CUP") {
			return true;
		}
		const matched = rows.filter((row) =>
			row.tenantId === tenantId && row.tipoGasto === type && row.referenciaId === operation.id,
		);
		if (matched.length === 0 || matched.some((row) => !appliedExpenseStates.has(row.estado))) {
			return true;
		}
		const amounts = matched.map((row) => {
			if (row.functionalCurrency?.trim().toUpperCase() !== "CUP") return null;
			return resolveAppliedReconciliationAmount(row);
		});
		return amounts.some((amount) => amount == null || amount <= 0) ||
			!isReconciledAmountComplete(operation.amount, amounts);
	});
	const compraServicioSinReconciliar = countUnverifiedCost(
		comprasServicio.map((row) => ({
			tenantId: row.tenantId,
			id: row.compraServicioId,
			amount: row.total,
			currency: row.moneda,
		})),
		"servicio",
		reconciliacionesCompraServicio,
	).length;
	const ventaServicioCostoSinReconciliar = countUnverifiedCost(
		ventasServicioCosto.map((row) => ({
			tenantId: row.tenantId,
			id: row.ventaServicioId,
			amount: Number(row.costo) * Number(row.cantidad),
			currency: row.moneda,
		})),
		"venta_servicio",
		reconciliacionesVentaServicio,
	).length;

	return {
		ventasSinReconciliar: ventasSinReconciliar.length,
		serviciosSinReconciliar: serviciosSinReconciliar.length,
		gastosSinReconciliar:
			gastosDESinReconciliar.length +
			gastosCompraSinReconciliar.length +
			compraServicioSinReconciliar +
			ventaServicioCostoSinReconciliar,
	};
}

/**
 * @description Verifies close blockers, allowing only directly linked open debt with no unverified payment.
 * @param {string} periodoId - Accounting period ID.
 * @param {AuthenticatedUser} user - Authenticated user injected by withAction.
 * @returns {Promise<{ ventasSinReconciliar: number; serviciosSinReconciliar: number; gastosSinReconciliar: number }>}
 */
export const verificarOperacionesPendientesAction = withAction(
	async (periodoId: string, user: AuthenticatedUser) => {
		const tenantId = requireTenant(user);

		const periodo = await prisma.periodoContable.findFirst({
			where: { periodoId, tenantId },
		});

		if (!periodo) {
			throw new ActionError("Período no encontrado", "NOT_FOUND");
		}

		return getPeriodClosePendingCounts(prisma, tenantId, periodo);
	},
);
