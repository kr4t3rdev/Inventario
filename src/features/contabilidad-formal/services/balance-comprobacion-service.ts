/**
 * @description Balance de comprobación (CTA-2): sumas y saldos por cuenta con
 * movimiento en el período. Cuatro columnas: sumas debe/haber y saldos
 * deudor/acreedor; los totales cuadran por construcción.
 * @module src/features/contabilidad-formal/services/balance-comprobacion-service
 */

import { prisma } from '@/lib/prisma';
import type { Prisma } from '@/generated/prisma/client';
import { historicalPostedStatus } from './historical-posted-status';
import { bookDecimal, functionalBookCurrency, sumBookValues } from './book-reading-values';

export interface FiltrosComprobacion {
	periodoId?: string;
	fechaDesde?: Date;
	fechaHasta?: Date;
}

export interface FilaComprobacion {
	cuentaId: string;
	codigo: string;
	nombre: string;
	tipo: string;
	naturaleza: string;
	sumaDebe: string;
	sumaHaber: string;
	saldoDeudor: string;
	saldoAcreedor: string;
}

export interface ResultadoComprobacion {
	filas: FilaComprobacion[];
	moneda: string;
	totales: {
		debe: string;
		haber: string;
		saldoDeudor: string;
		saldoAcreedor: string;
	};
}

/**
 * @description Genera el balance de comprobación del período/rango indicado.
 * @param {string} tenantId - Tenant propietario.
 * @param {FiltrosComprobacion} filtros - Período o rango de fechas.
 * @returns {Promise<ResultadoComprobacion>} Filas por cuenta y totales.
 */
export async function obtenerBalanceComprobacion(
	tenantId: string,
	filtros: FiltrosComprobacion,
): Promise<ResultadoComprobacion> {
	return prisma.$transaction((db) => leerBalanceComprobacion(db, tenantId, filtros), { isolationLevel: 'RepeatableRead' });
}
async function leerBalanceComprobacion(db: Prisma.TransactionClient, tenantId: string, filtros: FiltrosComprobacion): Promise<ResultadoComprobacion> {
	const moneda = await functionalBookCurrency(db, tenantId);
	const whereAsiento: Record<string, unknown> = {
		tenantId,
		OR: historicalPostedStatus,
	};
	if (filtros.periodoId) whereAsiento.periodoId = filtros.periodoId;
	if (filtros.fechaDesde || filtros.fechaHasta) {
		whereAsiento.fecha = {
			...(filtros.fechaDesde ? { gte: filtros.fechaDesde } : {}),
			...(filtros.fechaHasta ? { lte: filtros.fechaHasta } : {}),
		};
	}

	const agregados = await db.asientoLinea.groupBy({
		by: ['cuentaId'],
		where: { asiento: whereAsiento },
		_sum: { debe: true, haber: true },
	});

	const cuentasConMovimiento = agregados.map((a) => a.cuentaId);
	const cuentas = cuentasConMovimiento.length
		? await db.cuentaContable.findMany({
				where: { cuentaContableId: { in: cuentasConMovimiento }, tenantId },
				orderBy: { codigo: 'asc' },
			})
		: [];
	const porId = new Map(cuentas.map((c) => [c.cuentaContableId, c]));

	const filas: FilaComprobacion[] = agregados
		.map((a) => {
			const cuenta = porId.get(a.cuentaId);
			const sumaDebe = bookDecimal(a._sum.debe);
			const sumaHaber = bookDecimal(a._sum.haber);
			const diferencial = sumaDebe.sub(sumaHaber);
			return {
				cuentaId: a.cuentaId,
				codigo: cuenta?.codigo ?? '—',
				nombre: cuenta?.nombre ?? 'Cuenta desconocida',
				tipo: cuenta?.tipo ?? '',
				naturaleza: cuenta?.naturaleza ?? '',
				sumaDebe: sumaDebe.toFixed(),
				sumaHaber: sumaHaber.toFixed(),
				saldoDeudor: diferencial.gt(0) ? diferencial.toFixed() : '0',
				saldoAcreedor: diferencial.lt(0) ? diferencial.negated().toFixed() : '0',
			};
		})
		.sort((a, b) => a.codigo.localeCompare(b.codigo));

	return {
		filas,
		moneda,
		totales: {
			debe: sumBookValues(filas.map((f) => f.sumaDebe)),
			haber: sumBookValues(filas.map((f) => f.sumaHaber)),
			saldoDeudor: sumBookValues(filas.map((f) => f.saldoDeudor)),
			saldoAcreedor: sumBookValues(filas.map((f) => f.saldoAcreedor)),
		},
	};
}
