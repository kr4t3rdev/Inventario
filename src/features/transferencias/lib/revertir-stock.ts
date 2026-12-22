import { lockInventoryProducts } from '@/lib/services/inventory-product-lock';
import type { Prisma } from '@/generated/prisma/client';
import { ActionError } from '@/lib/server-actions';
import { upsertStockUbicacion } from '@/lib/services/stock-ubicacion-service';
import { getMovimientosDeOrigen, registrarMovimiento, revertirMovimientoKardex, revertirMovimientosDeOrigen, type MovimientoKardex } from '@/features/inventario/movimientos';

export type Extremo = { tipoUbicacion: 'almacen' | 'punto_venta'; ubicacionId: string };
type Traslado = { productoId: string; origen: Extremo; destino: Extremo; cantidad: number };

// Las secuencias antiguas podían etiquetar General automáticamente, incluso
// cuando el débito se repartió entre hojas. Solo HOJA certifica el delta real.
const traza = /^(SALIDA|ENTRADA)-\d+-HOJA-\d+$/;

const clave = (m: MovimientoKardex, secuencia = m.secuencia) =>
	JSON.stringify([m.productoId, m.tipoUbicacion, m.ubicacionId, m.ubicacionHijaId ?? null, secuencia]);

export function trazasActivas(movimientos: MovimientoKardex[], traslado: Traslado) {
	const compensadas = new Set(movimientos.filter(m => m.secuencia.startsWith('REV-')).map(m => clave(m, m.secuencia.slice(4))));
	const activos = movimientos.filter(m => !m.secuencia.startsWith('REV-') && !compensadas.has(clave(m)));
	if (!movimientos.some(m => traza.test(m.secuencia))) return null;
	const { productoId, origen, destino, cantidad } = traslado;

	let salida = 0, entrada = 0;
	for (const m of activos) {
		const extremo = m.cantidad < 0 ? origen : destino;
		const lado = m.cantidad < 0 ? 'SALIDA' : 'ENTRADA';
		if (!traza.test(m.secuencia) || !m.secuencia.startsWith(lado) || m.productoId !== productoId ||
			m.tipoUbicacion !== extremo.tipoUbicacion || m.ubicacionId !== extremo.ubicacionId ||
			(extremo.tipoUbicacion === 'almacen') !== Boolean(m.ubicacionHijaId) ||
			!Number.isSafeInteger(m.cantidad) || m.cantidad === 0) {
			throw new ActionError('Trazabilidad de traslado inconsistente', 'STOCK_DETALLE_INCONSISTENTE');
		}
		if (m.cantidad < 0) salida -= m.cantidad;
		else entrada += m.cantidad;
	}
	if (salida !== cantidad || entrada !== cantidad)
		throw new ActionError('Trazabilidad de traslado incompleta', 'STOCK_DETALLE_INCONSISTENTE');

	return activos;
}

export async function compensarTrazasTraslado(
	tx: Prisma.TransactionClient, tenantId: string, origenId: string, creadoPorId: string, activos: MovimientoKardex[],
) {
	const filtros = { tenantId, tipoOrigen: 'TRANSFERENCIA' as const, origenId };
	for (const m of [...activos].sort((a, b) => clave(a).localeCompare(clave(b)))) {
		const extremo = { tipoUbicacion: m.tipoUbicacion as Extremo['tipoUbicacion'], ubicacionId: m.ubicacionId };
		await upsertStockUbicacion(tx, { tenantId, productoId: m.productoId, ...extremo, ubicacionHijaId: m.ubicacionHijaId,
			modo: 'increment', delta: -m.cantidad });
		await revertirMovimientoKardex(tx, { ...filtros, productoId: m.productoId, ...extremo, ubicacionHijaId: m.ubicacionHijaId,
			cantidad: m.cantidad, costoUnitario: m.costoUnitario, secuencia: m.secuencia, creadoPorId });
	}
}

export async function revertirStockTraslado(
	tx: Prisma.TransactionClient, tenantId: string, origenId: string, creadoPorId: string, traslado: Traslado,
) {
	await lockInventoryProducts(tx, tenantId, [traslado.productoId]);
	const filtros = { tenantId, tipoOrigen: 'TRANSFERENCIA' as const, origenId };
	const activos = trazasActivas(await getMovimientosDeOrigen(tx, filtros), traslado);
	if (activos) {
		await compensarTrazasTraslado(tx, tenantId, origenId, creadoPorId, activos);
		return;
	}
	// Compatibilidad con documentos sin trazabilidad certificada.
	const { productoId, origen, destino, cantidad } = traslado;
	await upsertStockUbicacion(tx, { tenantId, productoId, ...origen, modo: 'increment', delta: cantidad });
	await upsertStockUbicacion(tx, { tenantId, productoId, ...destino, modo: 'increment', delta: -cantidad });
	await revertirMovimientosDeOrigen(tx, { ...filtros, creadoPorId });
}

export async function moverStockTraslado(
	tx: Prisma.TransactionClient, tenantId: string, origenId: string, creadoPorId: string,
	productoId: string, extremo: Extremo, delta: number, costoUnitario: number, indice: number, exacto = true,
) {
	const detalles: Array<{ ubicacionHijaId: string | null; cantidad: number }> = [];
	await upsertStockUbicacion(tx, { tenantId, productoId, ...extremo, modo: 'increment', delta,
		...(exacto ? { onDetalleDelta: (ubicacionHijaId: string, cantidad: number) => detalles.push({ ubicacionHijaId, cantidad }) } : {}) });
	if (!exacto || extremo.tipoUbicacion === 'punto_venta') detalles.push({ ubicacionHijaId: null, cantidad: delta });
	if (detalles.reduce((total, d) => total + d.cantidad, 0) !== delta)
		throw new ActionError('Trazabilidad de traslado incompleta', 'STOCK_DETALLE_INCONSISTENTE');
	for (const [n, detalle] of detalles.entries()) {
		await registrarMovimiento(tx, { tenantId, tipoOrigen: 'TRANSFERENCIA', origenId, productoId, ...extremo, ...detalle,
			costoUnitario, creadoPorId, secuencia: `${delta < 0 ? 'SALIDA' : 'ENTRADA'}-${indice}${exacto ? `-HOJA-${n}` : ''}` });
	}
}
