/**
 * @description Servicio de reversa formal (S6).
 *
 * Anula un asiento ya contabilizado mediante un **asiento inverso inmutable**:
 * no borra ni modifica el asiento original, sino que crea su contraasiento con
 * las líneas invertidas (debe/haber) y enlaza ambos. El original queda en
 * estado `ANULADO` apuntando al inverso, de modo que la traza forense conserva
 * ambos documentos.
 *
 * La reversa es idempotente: si el inverso ya existe y está contabilizado, la
 * operación devuelve su id sin duplicarlo; si el enlace no es consistente,
 * falla en lugar de ocultar la inconsistencia.
 *
 * La reversión depende del asiento ya persistido, no del modo de emisión
 * vigente: aun en off debe conservarse la historia. Sin original no crea nada.
 *
 * @module src/features/contabilidad-formal/services/reversal-service
 */
import { Prisma } from '@/generated/prisma/client';
import { ActionError } from '@/lib/server-actions';
import { PeriodoContableService } from '@/lib/services/periodo-contable-service';
import { PeriodoGuard } from '@/lib/services/periodo-contable-guard';
import {
	insertarAsientoConNumeracion,
	type ContextoPosting,
} from './posting-engine';
import { acquireAccountingTenantLock } from '@/features/contabilidad/services/accounting-tenant-lock-service';
import {
	advanceAccountingPeriodVersion,
	lockAccountingPeriodVersion,
} from '@/features/contabilidad/services/accounting-period-version-lock';

/** Origen de negocio cuyo asiento formal se debe anular si existe. */
export interface FormalEntryOrigin {
	/** Tipo de origen del evento formal (por ejemplo, `factura`). */
	tipo: string;
	/** Identificador del documento que originó el evento. */
	id: string;
}

/**
 * @description Anula asientos existentes mediante un asiento inverso inmutable.
 * Conserva las líneas y la evidencia FX originales, cambiando únicamente
 * debe/haber. La operación usa el período vigente, enlaza ambos asientos y debe
 * ejecutarse dentro de la misma transacción que revierte los efectos
 * operativos.
 * @param {Prisma.TransactionClient} tx - Transacción de reversión del documento.
 * @param {ContextoPosting} contexto - Tenant y usuario que revierte el documento.
 * @param {FormalEntryOrigin[]} origenes - Orígenes de eventos del documento.
 * @returns {Promise<string[]>} IDs de los asientos inversos creados o ya existentes.
 */
export async function reverseFormalEntries(
	tx: Prisma.TransactionClient,
	contexto: ContextoPosting,
	origenes: FormalEntryOrigin[],
): Promise<string[]> {
	const unicos = [...new Map(origenes.map((origen) => [
		`${origen.tipo}\u0000${origen.id}`,
		origen,
	])).values()];
	if (unicos.length === 0) return [];
	await acquireAccountingTenantLock(tx, contexto.tenantId);
	// Invalidar snapshots antiguos antes de consultar si existe el original.
	await lockAccountingPeriodVersion(tx, contexto.tenantId);

	const candidatos = await tx.asiento.findMany({
		where: {
			tenantId: contexto.tenantId,
			OR: unicos.map(({ tipo, id }) => ({ origenTipo: tipo, origenId: id })),
		},
		select: { asientoId: true },
		orderBy: [{ createdAt: 'asc' }, { asientoId: 'asc' }],
	});
	if (candidatos.length === 0) return [];
	const reversos: string[] = [];

	for (const candidato of candidatos) {
		await tx.$queryRaw`
			SELECT 1 FROM "asientos"
			WHERE "asientoId" = ${candidato.asientoId}
				AND "tenantId" = ${contexto.tenantId}
			FOR UPDATE
		`;
		const original = await tx.asiento.findFirst({
			where: { asientoId: candidato.asientoId, tenantId: contexto.tenantId },
			include: { lineas: { orderBy: { orden: 'asc' } } },
		});
		if (!original) continue;

		const reversoExistente = await tx.asiento.findUnique({
			where: {
				tenantId_origenTipo_origenId: {
					tenantId: contexto.tenantId,
					origenTipo: 'REVERSO_ASIENTO',
					origenId: original.asientoId,
				},
			},
			select: { asientoId: true, estado: true, fecha: true },
		});
		if (reversoExistente && reversoExistente.fecha < original.fecha) {
			throw new ActionError(
				`El reverso del asiento ${original.asientoId} precede al asiento original`,
				'ASIENTO_REVERSO_INCONSISTENTE',
			);
		}
		if (original.revertidoPorId) {
			if (
				original.estado !== 'ANULADO' ||
				reversoExistente?.asientoId !== original.revertidoPorId ||
				reversoExistente.estado !== 'CONTABILIZADO'
			) {
				throw new ActionError(
					`El enlace de reversión del asiento ${original.asientoId} no es consistente`,
					'ASIENTO_REVERSO_INCONSISTENTE',
				);
			}
			reversos.push(reversoExistente.asientoId);
			continue;
		}
		if (reversoExistente && reversoExistente.estado !== 'CONTABILIZADO') {
			throw new ActionError(
				`El asiento inverso del asiento ${original.asientoId} no está contabilizado`,
				'ASIENTO_REVERSO_INCONSISTENTE',
			);
		}
		if (reversoExistente) {
			if (original.estado !== 'CONTABILIZADO') {
				throw new ActionError(
					`El asiento ${original.asientoId} tiene un reverso pero no está contabilizado`,
					'ASIENTO_REVERSO_INCONSISTENTE',
				);
			}
		} else if (original.estado !== 'CONTABILIZADO') {
			throw new ActionError(
				`El asiento ${original.asientoId} no se puede revertir desde su estado actual`,
				'ASIENTO_NO_REVERSIBLE',
			);
		}

		if (original.lineas.length < 2 || !asientoEstaCuadrado(original.lineas)) {
			throw new ActionError(
				`El asiento ${original.asientoId} está incompleto o descuadrado`,
				'ASIENTO_ORIGEN_INVALIDO',
			);
		}

		const fecha = new Date();
		if (original.fecha > fecha) {
			throw new ActionError(
				'El asiento original tiene fecha futura; requiere corrección contable explícita',
				'ASIENTO_FECHA_FUTURA',
			);
		}
		const origenReverso = { tipo: 'REVERSO_ASIENTO', id: original.asientoId };
		await advanceAccountingPeriodVersion(tx, contexto.tenantId);
		const validacion = await PeriodoGuard.assertWritable(
			fecha,
			contexto.tenantId,
			'asiento',
			{
				actorId: contexto.userId,
				actorTipo: 'USUARIO',
				origen: origenReverso,
			},
			tx,
		);
		if (!validacion.permitido) {
			throw new ActionError(
				validacion.error ?? 'El período contable está cerrado para la reversión',
				validacion.codigo ?? 'PERIODO_CERRADO',
			);
		}
		const resolucion = await PeriodoContableService.resolverPeriodoActivo(
			fecha,
			contexto.tenantId,
			undefined,
			tx,
		);
		if (!resolucion.periodo) {
			throw new ActionError(
				'No existe un período contable abierto para la reversión',
				'PERIODO_NO_EXISTE',
			);
		}
		if (!resolucion.esWritable) {
			throw new ActionError(
				'El período contable está cerrado para la reversión',
				'PERIODO_CERRADO',
			);
		}

		const insertado = reversoExistente ?? await insertarAsientoConNumeracion(
			tx,
			contexto,
			{
				diarioId: original.diarioId,
				periodoId: resolucion.periodo.periodoId,
				fecha,
				descripcion: `Reversión del asiento ${original.numero}`,
				origenTipo: origenReverso.tipo,
				origenId: origenReverso.id,
				createdBy: contexto.userId,
				lineas: original.lineas.map((linea, index) => ({
					orden: index + 1,
					cuentaId: linea.cuentaId,
					debe: linea.haber,
					haber: linea.debe,
					monedaOriginal: linea.monedaOriginal,
					montoOriginal: linea.montoOriginal,
					tasaCambio: linea.tasaCambio,
					fxEvidenceFingerprint: linea.fxEvidenceFingerprint,
					referencia: linea.referencia,
				})),
			},
		);
		const actualizado = await tx.asiento.updateMany({
			where: {
				asientoId: original.asientoId,
				tenantId: contexto.tenantId,
				estado: 'CONTABILIZADO',
				revertidoPorId: null,
			},
			data: { estado: 'ANULADO', revertidoPorId: insertado.asientoId },
		});
		if (actualizado.count !== 1) {
			throw new ActionError(
				`El asiento ${original.asientoId} cambió durante la reversión`,
				'ASIENTO_REVERSO_CONFLICTO',
			);
		}
		reversos.push(insertado.asientoId);
	}

	return reversos;
}

/**
 * @description Verifica que las líneas del asiento origen formen un cuadre con
 * debe positivo igual al haber.
 * @param {Array<{ debe: Prisma.Decimal; haber: Prisma.Decimal }>} lineas - Líneas del asiento.
 * @returns {boolean} `true` si el asiento está cuadrado.
 */
function asientoEstaCuadrado(
	lineas: Array<{ debe: Prisma.Decimal; haber: Prisma.Decimal }>,
): boolean {
	const debe = lineas.reduce((total, linea) => total.plus(linea.debe), new Prisma.Decimal(0));
	const haber = lineas.reduce((total, linea) => total.plus(linea.haber), new Prisma.Decimal(0));
	return debe.gt(0) && debe.eq(haber);
}
