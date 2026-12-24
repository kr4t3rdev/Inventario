/**
 * @description Verificador forense del replay: reconcilia las fuentes
 * aprobadas en el preflight contra la evidencia persistida en el libro.
 *
 * Es una función pura: no consulta la base ni el estado de runtime. Recibe el
 * snapshot inmutable que se aprobó y las filas del libro leídas en la misma
 * transaccion que contabilizó el replay.
 *
 * @module src/features/contabilidad-formal/services/replay-reconciliation
 */
import { Prisma } from '@/generated/prisma/client';
import type { ReplayPreflightDigestSnapshot, ReplayPreflightSourceSnapshot } from './replay-preflight-digest';

/** Evidencia del libro inspeccionada dentro de la transaccion del replay. */
export interface ReplayLedgerEvidence {
	tenantId: string;
	periodoId: string;
	replayRunId: string | null;
	estado: string;
	origenTipo: string;
	origenId: string;
	fecha: Date;
	descripcion: string;
	lineas: Array<{
		cuentaId?: string;
		cuenta?: { roles: Array<{ rol: string }> };
		debe: Prisma.Decimal;
		haber: Prisma.Decimal;
		monedaOriginal: string;
		montoOriginal: Prisma.Decimal;
		tasaCambio: Prisma.Decimal | null;
		fxEvidenceFingerprint: string | null;
	}>;
}

/** Comprueba las dos líneas completas de un devengo/reverso FIFO funcional. */
function matchesFifoPair(
	lines: ReplayLedgerEvidence['lineas'], cost: Prisma.Decimal, currency: string | null,
	debitRole: string, creditRole: string,
): boolean {
	if (lines.length !== 2 || !currency || !cost.isFinite() || !cost.gt(0)) return false;
	const matches = (line: ReplayLedgerEvidence['lineas'][number], role: string, debit: boolean): boolean =>
		Boolean(line.cuentaId && line.cuenta?.roles.some((mapped) => mapped.rol === role)) &&
		line.monedaOriginal === currency && line.montoOriginal.eq(cost) &&
		line.tasaCambio === null && line.fxEvidenceFingerprint === null &&
		(debit ? line.debe.eq(cost) && line.haber.eq(0) : line.haber.eq(cost) && line.debe.eq(0));
	const debit = lines.find((line) => matches(line, debitRole, true));
	const credit = lines.find((line) => matches(line, creditRole, false));
	return Boolean(debit && credit && debit.cuentaId !== credit.cuentaId);
}

/** Evalúa la descripción persistida; únicamente reconoce las dos variantes conocidas del costo de venta. */
function matchesDescription(source: ReplayPreflightSourceSnapshot, row: ReplayLedgerEvidence): boolean {
	if (row.descripcion === source.semantics.descripcion) return true;
	return source.classification === 'YA_POSTEADO' && source.identity.sourceType === 'venta_costo' &&
		source.semantics.tipo === 'COSTO_VENTA_DEVENGADO' &&
		source.semantics.descripcion === `Costo FIFO histórico de venta ${source.identity.sourceId}` &&
		row.descripcion === `Costo de venta devengado ${source.identity.sourceId}`;
}

/** Diferencia forense entre la fuente aprobada y el asiento persistido. */
interface ReplayDifference extends Prisma.InputJsonObject {
	sourceType: string;
	sourceId: string;
	cause: string;
	difference?: string;
}

/**
 * @description Reconcilia las identidades y la valoracion aprobadas contra la
 * evidencia persistida del libro.
 *
 * Cada fuente aprobada (`REPLAYABLE` o `YA_POSTEADO`) debe tener exactamente un
 * asiento contabilizado en el período, con la misma fecha y descripción, líneas
 * que cuadren y sin importes negativos, y con la valoracion funcional que se
 * aprobó. Las fuentes nuevas (`REPLAYABLE`) deben además pertenecer a la
 * ejecución (`replayRunId`).
 *
 * @param {ReplayPreflightDigestSnapshot} snapshot - Snapshot aprobado, no una nueva valoracion.
 * @param {ReplayLedgerEvidence[]} entries - Filas del libro leidas despues de contabilizar.
 * @param {string} replayRunId - Linaje exigido a las fuentes nuevas.
 * @returns {object} Diagnostico acotado del replay; no sustituye la validacion global del libro.
 */
export function reconcileReplaySnapshot(
	snapshot: ReplayPreflightDigestSnapshot,
	entries: ReplayLedgerEvidence[],
	replayRunId: string,
) {
	const differences: ReplayDifference[] = [];
	const expected = snapshot.sources.filter((source) =>
		source.classification === 'REPLAYABLE' || source.classification === 'YA_POSTEADO');
	let matchedCount = 0;
	for (const source of expected) {
		const { sourceType, sourceId } = source.identity;
		const rows = entries.filter((row) => row.origenTipo === sourceType && row.origenId === sourceId);
		const add = (cause: string, difference?: string): void => {
			differences.push({ sourceType, sourceId, cause, ...(difference ? { difference } : {}) });
		};
		if (rows.length !== 1) {
			add(rows.length ? 'DUPLICATE_ENTRY' : 'MISSING_ENTRY');
			continue;
		}
		const row = rows[0];
		const before = differences.length;
		if (
			row.tenantId !== snapshot.tenantId ||
			row.periodoId !== snapshot.period.periodId ||
			row.estado !== 'CONTABILIZADO' ||
			row.fecha.getTime() !== new Date(source.semantics.fecha).getTime() ||
			!matchesDescription(source, row)
		) {
			add('ENTRY_SCOPE_OR_SEMANTICS_MISMATCH');
		}
		if (source.classification === 'REPLAYABLE' && row.replayRunId !== replayRunId) {
			add('REPLAY_LINEAGE_MISMATCH');
		}
		const debit = row.lineas.reduce((sum, line) => sum.add(line.debe), new Prisma.Decimal(0));
		const credit = row.lineas.reduce((sum, line) => sum.add(line.haber), new Prisma.Decimal(0));
		if (!debit.eq(credit)) {
			add('UNBALANCED_ENTRY', debit.sub(credit).toFixed());
		}
		if (
			row.lineas.length < 2 ||
			row.lineas.some((line) => line.debe.lt(0) || line.haber.lt(0) || line.debe.gt(0) === line.haber.gt(0))
		) {
			add('INVALID_ENTRY_LINES');
		}
		const value = source.valuation;
		const functional = value.functionalAmount === null
			? null
			: new Prisma.Decimal(value.functionalAmount).toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP);
		const original = value.originalAmount === null ? null : new Prisma.Decimal(value.originalAmount);
		const rate = value.fxRate === null ? null : new Prisma.Decimal(value.fxRate);
		const sourceIsCost = sourceType === 'venta_costo' && source.semantics.tipo === 'COSTO_VENTA_DEVENGADO';
		const insufficientHistoricalCost = sourceIsCost && source.classification === 'YA_POSTEADO' &&
			source.omissionCause === 'DEVOLUCION_FIFO_NO_RECONSTRUIBLE' && functional === null;
		const costOnlyReturn = sourceType === 'devolucion_venta' && source.semantics.tipo === 'DEVOLUCION_VENTA' &&
			original?.eq(0) && functional?.eq(0) && source.semantics.auxiliares.costoFifo !== null;
		const matchesValuation = costOnlyReturn
			? matchesFifoPair(row.lineas, new Prisma.Decimal(source.semantics.auxiliares.costoFifo!).toDecimalPlaces(4,
				Prisma.Decimal.ROUND_HALF_UP), value.functionalCurrency, 'INVENTARIOS', 'COSTO_VENTAS')
			: sourceIsCost
				? functional !== null && original !== null && original.eq(functional) &&
					value.originalCurrency === value.functionalCurrency && rate === null &&
					value.fxEvidenceFingerprint === null &&
					matchesFifoPair(row.lineas, functional, value.functionalCurrency, 'COSTO_VENTAS', 'INVENTARIOS')
				: original && functional && row.lineas.some((line) =>
					line.monedaOriginal === value.originalCurrency &&
					line.montoOriginal.eq(original) &&
					(rate === null ? line.tasaCambio === null : line.tasaCambio?.eq(rate)) &&
					line.fxEvidenceFingerprint === value.fxEvidenceFingerprint &&
					(line.debe.eq(functional) || line.haber.eq(functional)));
		if (insufficientHistoricalCost) {
			add('SOURCE_VALUATION_UNVERIFIABLE');
		} else if (!matchesValuation) {
			add('SOURCE_VALUATION_MISMATCH');
		}
		if (before === differences.length) matchedCount += 1;
	}
	return {
		scope: 'APPROVED_SOURCE_SNAPSHOT' as const,
		status: differences.length ? ('NO_CONFORME' as const) : ('CONFORME' as const),
		expectedCount: expected.length,
		matchedCount,
		differences,
		enforceReady: false as const,
	};
}
