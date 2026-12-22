import { costoMovimientoConsistente } from '@/features/inventario/costo-movimiento';
import type { Prisma } from '@/generated/prisma/client';
import { ActionError } from '@/lib/server-actions';
import { upsertStockUbicacion } from '@/lib/services/stock-ubicacion-service';
import { getMovimientosDeOrigen, registrarMovimiento, revertirMovimientoKardex, revertirMovimientosDeOrigen } from '@/features/inventario/movimientos';

type Snapshot = Pick<Prisma.MermaGetPayload<object>, 'mermaId' | 'tenantId' | 'productoId' | 'cantidad' | 'almacenId' | 'updatedAt'>;
type MovimientoTx = Parameters<typeof registrarMovimiento>[0];
type MermaMovimiento = { tenantId: string; productoId: string; almacenId: string | null; cantidad: number; mermaId: string; creadoPorId: string };
const exacta = /^SALIDA-\d+-HOJA-\d+$/;

/** Reclamar la versión antes de tocar stock, ajustes, kardex o asientos. */
export async function reclamarMerma(tx: Pick<Prisma.TransactionClient, 'merma' | 'producto' | 'almacen'>, snapshot: Snapshot) {
	const updatedAt = new Date(Math.max(Date.now(), (snapshot.updatedAt?.getTime() ?? 0) + 1));
	const claim = await tx.merma.updateMany({ where: snapshot, data: { updatedAt } });
	if (claim.count !== 1) throw new ActionError('La merma cambió; vuelve a cargarla', 'CONFLICT');
	const producto = await tx.producto.findFirst({ where: { id: snapshot.productoId, tenantId: snapshot.tenantId }, select: { id: true } });
	const almacen = snapshot.almacenId && await tx.almacen.findFirst({ where: { almacenId: snapshot.almacenId, tenantId: snapshot.tenantId }, select: { almacenId: true } });
	if (!producto || (snapshot.almacenId && !almacen)) throw new ActionError('Merma sin referencias verificables', 'NOT_FOUND');
	return updatedAt;
}

export async function debitarMermaTrazada(tx: MovimientoTx, m: MermaMovimiento & { almacenId: string; costoUnitario: number; indice: number }) {
	const hojas: Array<{ ubicacionHijaId: string; cantidad: number }> = [];
	await upsertStockUbicacion(tx, { tenantId: m.tenantId, productoId: m.productoId, tipoUbicacion: 'almacen',
		ubicacionId: m.almacenId, modo: 'increment', delta: -m.cantidad,
		onDetalleDelta: (ubicacionHijaId, cantidad) => hojas.push({ ubicacionHijaId, cantidad }) });
	if (hojas.reduce((total, h) => total + h.cantidad, 0) !== -m.cantidad)
		throw new ActionError('Trazabilidad de merma incompleta', 'STOCK_DETALLE_INCONSISTENTE');
	for (const [n, hoja] of hojas.entries())
		await registrarMovimiento(tx, { tenantId: m.tenantId, productoId: m.productoId, tipoOrigen: 'MERMA',
			origenId: m.mermaId, tipoUbicacion: 'almacen', ubicacionId: m.almacenId, ...hoja,
			secuencia: `SALIDA-${m.indice}-HOJA-${n}`, costoUnitario: m.costoUnitario, creadoPorId: m.creadoPorId });
}

export async function revertirStockMerma(tx: MovimientoTx, m: MermaMovimiento) {
	const filtros = { tenantId: m.tenantId, tipoOrigen: 'MERMA' as const, origenId: m.mermaId };
	const movimientos = await getMovimientosDeOrigen(tx, filtros);
	if (!movimientos.some(x => exacta.test(x.secuencia))) {
		if (m.almacenId) {
			await upsertStockUbicacion(tx, { tenantId: m.tenantId, productoId: m.productoId, tipoUbicacion: 'almacen',
				ubicacionId: m.almacenId, modo: 'increment', delta: m.cantidad });
			await revertirMovimientosDeOrigen(tx, { ...filtros, creadoPorId: m.creadoPorId });
		} else if (movimientos.length) throw new ActionError('Merma sin almacén verificable', 'STOCK_DETALLE_INCONSISTENTE');
		return movimientos;
	}
	const corresponde = (x: (typeof movimientos)[number], r: (typeof movimientos)[number]) =>
		r.secuencia === 'REV-' + x.secuencia && r.productoId === x.productoId && r.tipoUbicacion === x.tipoUbicacion &&
		r.ubicacionId === x.ubicacionId && (!exacta.test(x.secuencia) ||
			(r.ubicacionHijaId === x.ubicacionHijaId && r.cantidad === -x.cantidad && r.costoUnitario === x.costoUnitario &&
				r.costoTotal === -x.costoTotal));
	if (movimientos.some(r => r.secuencia.startsWith('REV-') && exacta.test(r.secuencia.slice(4)) &&
		!movimientos.some(x => corresponde(x, r))))
		throw new ActionError('Compensación de merma incompatible', 'STOCK_DETALLE_INCONSISTENTE');
	const activos = movimientos.filter(x => !x.secuencia.startsWith('REV-') && !movimientos.some(r => corresponde(x, r)));
	if (activos.some(x => !exacta.test(x.secuencia) || x.productoId !== m.productoId || x.tipoUbicacion !== 'almacen' ||
		x.ubicacionId !== m.almacenId || !x.ubicacionHijaId || !Number.isSafeInteger(x.cantidad) || x.cantidad >= 0 || x.costoUnitario < 0 || !costoMovimientoConsistente(x.cantidad, x.costoUnitario, x.costoTotal)) ||
		activos.reduce((sum, x) => sum - x.cantidad, 0) !== m.cantidad)
		throw new ActionError('Trazabilidad de merma inconsistente', 'STOCK_DETALLE_INCONSISTENTE');
	for (const x of activos.sort((a,b) => a.ubicacionHijaId!.localeCompare(b.ubicacionHijaId!))) {
		await upsertStockUbicacion(tx, { tenantId: m.tenantId, productoId: m.productoId, tipoUbicacion: 'almacen',
			ubicacionId: m.almacenId!, ubicacionHijaId: x.ubicacionHijaId, modo: 'increment', delta: -x.cantidad });
		await revertirMovimientoKardex(tx, { ...filtros, productoId: m.productoId, tipoUbicacion: 'almacen',
			ubicacionId: m.almacenId!, ubicacionHijaId: x.ubicacionHijaId, cantidad: x.cantidad,
			costoUnitario: x.costoUnitario, secuencia: x.secuencia, creadoPorId: m.creadoPorId });
	}
	return movimientos;
}
