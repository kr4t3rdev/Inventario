/**
 * @description Libro diario de la capa de contabilidad formal (CTA-2):
 * asientos del período (o rango de fechas) con sus líneas, paginados por
 * desplazamiento. Moneda de presentación: funcional.
 * @module src/features/contabilidad-formal/services/libro-diario-service
 */

import { prisma } from '@/lib/prisma';
import type { Prisma } from '@/generated/prisma/client';
import { bookDecimal, functionalBookCurrency, sumBookValues } from './book-reading-values';

/** Filtros del libro diario. */
export interface FiltrosLibroDiario {
	periodoId?: string;
	diarioId?: string;
	fechaDesde?: Date;
	fechaHasta?: Date;
	page?: number;
	limit?: number;
}

export interface LineaDiario {
	orden: number;
	cuentaCodigo: string;
	cuentaNombre: string;
	debe: string;
	haber: string;
	monedaOriginal: string;
	montoOriginal: string;
	referencia: string | null;
}

export interface AsientoDiario {
	asientoId: string;
	/** Etiqueta legible: `VTA-42` (código del diario + número). */
	etiqueta: string;
	numero: number;
	diarioCodigo: string;
	diarioNombre: string;
	fecha: Date;
	descripcion: string;
	origenTipo: string;
	origenId: string;
	estado: string;
	lineas: LineaDiario[];
	totalDebe: string;
	totalHaber: string;
}

export interface ResultadoLibroDiario {
	asientos: AsientoDiario[];
	total: number;
	page: number;
	paginas: number;
	limit: number;
	moneda: string;
	totales: { debe: string; haber: string };
}

const LIMIT_DEFAULT = 50;
const LIMIT_MAX = 200;

/**
 * @description Devuelve el libro diario del tenant paginado.
 * @param {string} tenantId - Tenant dueño de los asientos.
 * @param {FiltrosLibroDiario} filtros - Período/diario/fechas + paginación.
 * @returns {Promise<ResultadoLibroDiario>} Asientos con líneas y totales.
 */
export async function obtenerLibroDiario(
	tenantId: string,
	filtros: FiltrosLibroDiario,
): Promise<ResultadoLibroDiario> {
	return prisma.$transaction((db) => leerLibroDiario(db, tenantId, filtros), { isolationLevel: 'RepeatableRead' });
}

async function leerLibroDiario(db: Prisma.TransactionClient, tenantId: string, filtros: FiltrosLibroDiario): Promise<ResultadoLibroDiario> {
	const moneda = await functionalBookCurrency(db, tenantId);
	const page = Math.max(1, filtros.page ?? 1);
	const limit = Math.min(Math.max(1, filtros.limit ?? LIMIT_DEFAULT), LIMIT_MAX);

	const where: Record<string, unknown> = { tenantId };
	if (filtros.periodoId) where.periodoId = filtros.periodoId;
	if (filtros.diarioId) where.diarioId = filtros.diarioId;
	if (filtros.fechaDesde || filtros.fechaHasta) {
		where.fecha = {
			...(filtros.fechaDesde ? { gte: filtros.fechaDesde } : {}),
			...(filtros.fechaHasta ? { lte: filtros.fechaHasta } : {}),
		};
	}

	const [filas, total] = await Promise.all([
		db.asiento.findMany({
			where,
			orderBy: [{ fecha: 'asc' }, { numero: 'asc' }],
			skip: (page - 1) * limit,
			take: limit,
			include: {
				diario: { select: { codigo: true, nombre: true } },
				lineas: {
					orderBy: { orden: 'asc' },
					include: {
						cuenta: { select: { codigo: true, nombre: true } },
					},
				},
			},
		}),
		db.asiento.count({ where }),
	]);

	const asientos: AsientoDiario[] = filas.map((a) => {
		const lineas: LineaDiario[] = a.lineas.map((l) => ({
			orden: l.orden,
			cuentaCodigo: l.cuenta.codigo,
			cuentaNombre: l.cuenta.nombre,
			debe: bookDecimal(l.debe).toFixed(),
			haber: bookDecimal(l.haber).toFixed(),
			monedaOriginal: l.monedaOriginal,
			montoOriginal: bookDecimal(l.montoOriginal).toFixed(),
			referencia: l.referencia,
		}));
		return {
			asientoId: a.asientoId,
			etiqueta: `${a.diario.codigo}-${a.numero}`,
			numero: a.numero,
			diarioCodigo: a.diario.codigo,
			diarioNombre: a.diario.nombre,
			fecha: a.fecha,
			descripcion: a.descripcion,
			origenTipo: a.origenTipo,
			origenId: a.origenId,
			estado: a.estado,
			lineas,
			totalDebe: sumBookValues(lineas.map((l) => l.debe)),
			totalHaber: sumBookValues(lineas.map((l) => l.haber)),
		};
	});

	return {
		asientos,
		moneda,
		total,
		page,
		paginas: Math.max(1, Math.ceil(total / limit)),
		limit,
		totales: {
			debe: sumBookValues(asientos.map((a) => a.totalDebe)),
			haber: sumBookValues(asientos.map((a) => a.totalHaber)),
		},
	};
}
