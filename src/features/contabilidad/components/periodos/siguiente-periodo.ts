/**
 * @description Calcula el rango civil del mes posterior a una fecha de cierre.
 * @param {string | Date} fechaFin - Fecha de cierre del período aprobado.
 * @returns {{ fechaInicio: string; fechaFin: string }} Rango ISO con fin de día UTC.
 */
export function calcularRangoMensualSiguiente(fechaFin: string | Date): {
	fechaInicio: string;
	fechaFin: string;
} {
	const finAnterior = new Date(fechaFin);
	if (Number.isNaN(finAnterior.getTime())) throw new Error("La fecha de cierre no es válida");
	const ultimoDiaAnterior = new Date(Date.UTC(
		finAnterior.getUTCFullYear(),
		finAnterior.getUTCMonth() + 1,
		0,
	));
	if (finAnterior.getUTCDate() !== ultimoDiaAnterior.getUTCDate()) {
		throw new Error("El período aprobado debe terminar el último día del mes para abrir el siguiente");
	}
	const inicio = new Date(Date.UTC(finAnterior.getUTCFullYear(), finAnterior.getUTCMonth() + 1, 1));
	const ultimoDia = new Date(Date.UTC(inicio.getUTCFullYear(), inicio.getUTCMonth() + 1, 0));
	return {
		fechaInicio: inicio.toISOString().slice(0, 10),
		fechaFin: ultimoDia.toISOString().slice(0, 10),
	};
}
