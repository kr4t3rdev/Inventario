/**
 * @description Libro mayor de una cuenta (CTA-2): saldo inicial del período +
 * movimientos con saldo corrido según la naturaleza de la cuenta.
 * @module src/features/contabilidad-formal/services/libro-mayor-service
 */

import { endOfDay } from '@/lib/date-range';
import { prisma } from '@/lib/prisma';
import type { Prisma } from '@/generated/prisma/client';
import { historicalPostedStatus } from './historical-posted-status';
import { bookDecimal, functionalBookCurrency, sumBookValues } from './book-reading-values';

/** Filtros del libro mayor (rango de fechas obligatorio). */
export interface FiltrosLibroMayor {
	cuentaId: string;
	fechaDesde: string;
	fechaHasta: string;
}

export interface MovimientoMayor {
	asientoId: string;
	etiqueta: string;
	fecha: Date;
	descripcion: string;
	origenTipo: string;
	origenId: string;
	debe: string;
	haber: string;
	saldoCorrido: string;
}

export interface ResultadoLibroMayor {
	cuenta: {
		codigo: string;
		nombre: string;
		tipo: string;
		naturaleza: string;
	};
	saldoInicial: string;
	movimientos: MovimientoMayor[];
	saldoFinal: string;
	moneda: string;
	totales: { debe: string; haber: string };
}

/**
 * @description Libro mayor de una cuenta con saldo corrido.
 * @param {string} tenantId - Tenant propietario.
 * @param {FiltrosLibroMayor} filtros - Cuenta y rango de fechas.
 * @returns {Promise<ResultadoLibroMayor>} Movimientos y saldos.
 */
export async function obtenerLibroMayor(
	tenantId: string,
	filtros: FiltrosLibroMayor,
): Promise<ResultadoLibroMayor> {
	return prisma.$transaction((db) => leerLibroMayor(db, tenantId, filtros), { isolationLevel: 'RepeatableRead' });
}
/** @internal El llamador debe proporcionar una transacción RepeatableRead. */
export async function leerLibroMayor(db: Prisma.TransactionClient, tenantId: string, filtros: FiltrosLibroMayor): Promise<ResultadoLibroMayor> {
	const cuenta = await db.cuentaContable.findFirst({
		where: { cuentaContableId: filtros.cuentaId, tenantId },
	});
	if (!cuenta) {
		throw new Error('Cuenta contable no encontrada');
	}

	const monedaFuncional = await functionalBookCurrency(db, tenantId);

	const desde = new Date(filtros.fechaDesde);
	const hasta = /^\d{4}-\d{2}-\d{2}$/.test(filtros.fechaHasta)
		? endOfDay(filtros.fechaHasta)
		: new Date(filtros.fechaHasta);

	// Saldo inicial: agregado de todos los asientos anteriores al período.
	const [agregadoPrevio] = await db.asientoLinea.groupBy({
		by: ['cuentaId'],
		where: {
			cuentaId: cuenta.cuentaContableId,
			asiento: { tenantId, fecha: { lt: desde }, OR: historicalPostedStatus },
		},
		_sum: { debe: true, haber: true },
	});
	const debePrev = bookDecimal(agregadoPrevio?._sum.debe);
	const haberPrev = bookDecimal(agregadoPrevio?._sum.haber);
	const saldoInicial =
		cuenta.naturaleza === 'DEUDORA' ? debePrev.sub(haberPrev) : haberPrev.sub(debePrev);

	const lineas = await db.asientoLinea.findMany({
		where: {
			cuentaId: cuenta.cuentaContableId,
			asiento: { tenantId, fecha: { gte: desde, lte: hasta }, OR: historicalPostedStatus },
		},
		orderBy: [{ asiento: { fecha: 'asc' } }, { asiento: { numero: 'asc' } }, { orden: 'asc' }],
		include: {
			asiento: {
				select: {
					asientoId: true,
					numero: true,
					fecha: true,
					descripcion: true,
					origenTipo: true,
					origenId: true,
					diario: { select: { codigo: true } },
				},
			},
		},
	});

	let corrido = saldoInicial;
	const movimientos: MovimientoMayor[] = lineas.map((l) => {
		const debe = bookDecimal(l.debe);
		const haber = bookDecimal(l.haber);
		corrido = corrido.add(cuenta.naturaleza === 'DEUDORA' ? debe.sub(haber) : haber.sub(debe));
		return {
			asientoId: l.asiento.asientoId,
			etiqueta: `${l.asiento.diario.codigo}-${l.asiento.numero}`,
			fecha: l.asiento.fecha,
			descripcion: l.asiento.descripcion,
			origenTipo: l.asiento.origenTipo,
			origenId: l.asiento.origenId,
			debe: debe.toFixed(),
			haber: haber.toFixed(),
			saldoCorrido: corrido.toFixed(),
		};
	});

	const totalDebe = sumBookValues(movimientos.map((m) => m.debe));
	const totalHaber = sumBookValues(movimientos.map((m) => m.haber));

	return {
		cuenta: {
			codigo: cuenta.codigo,
			nombre: cuenta.nombre,
			tipo: cuenta.tipo,
			naturaleza: cuenta.naturaleza,
		},
		saldoInicial: saldoInicial.toFixed(),
		movimientos,
		saldoFinal: corrido.toFixed(),
		moneda: monedaFuncional,
		totales: { debe: totalDebe, haber: totalHaber },
	};
}
