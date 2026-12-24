import type { Prisma } from '@/generated/prisma/client';
import { endOfDay } from '@/lib/date-range';

interface BookPeriodFilters {
	periodoId?: string;
	fechaDesde?: Date;
	fechaHasta?: Date;
}

/** El período seleccionado cubre su intervalo civil completo, incluidos los subperíodos. */
export async function bookPeriodScope(
	db: Prisma.TransactionClient,
	tenantId: string,
	filtros: BookPeriodFilters,
): Promise<Prisma.AsientoWhereInput> {
	let desde = filtros.fechaDesde;
	let hasta = filtros.fechaHasta;
	if (filtros.periodoId) {
		const periodo = await db.periodoContable.findFirst({
			where: { tenantId, periodoId: filtros.periodoId },
			select: { fechaInicio: true, fechaFin: true },
		});
		if (!periodo) return { periodoId: { in: [] } };
		const finCivil = endOfDay(periodo.fechaFin.toISOString());
		if (!desde || desde < periodo.fechaInicio) desde = periodo.fechaInicio;
		if (!hasta || hasta > finCivil) hasta = finCivil;
	}
	return desde || hasta ? {
		fecha: {
			...(desde ? { gte: desde } : {}),
			...(hasta ? { lte: hasta } : {}),
		},
	} : {};
}
