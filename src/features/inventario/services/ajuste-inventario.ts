import { Prisma } from '@/generated/prisma/client';
import type { AuthenticatedUser } from '@/lib/auth-middleware';
import { isTransactionWriteConflict } from '@/lib/db/transaction-write-conflict';
import { prisma } from '@/lib/prisma';
import { ActionError } from '@/lib/server-actions';
import { upsertStockUbicacion } from '@/lib/services/stock-ubicacion-service';
import { requireFeature, requireTenant } from '@/lib/services/tenant-scope';
import { registrarMovimiento } from '@/features/inventario/movimientos';
import type { CreateAjusteInput } from '@/features/inventario/schemas';

interface OperacionMovil {
	id: string;
	versionStock: string | null;
}

/** @description Comprueba que la ubicación pertenece a la empresa. */
export async function validarUbicacionAjuste(
	tx: Pick<Prisma.TransactionClient, 'almacen' | 'puntoDeVenta'>,
	tenantId: string, tipo: CreateAjusteInput['tipoUbicacion'], ubicacionId: string,
) {
	const ubicacion = tipo === 'almacen'
		? await tx.almacen.findFirst({ where: { tenantId, almacenId: ubicacionId }, select: { almacenId: true } })
		: await tx.puntoDeVenta.findFirst({ where: { tenantId, pvId: ubicacionId }, select: { pvId: true } });
	if (!ubicacion) throw new ActionError('Ubicación no encontrada', 'NOT_FOUND');
}

/** @description Impide ajustes directos durante un conteo físico de la ubicación. */
export async function exigirSinConteoActivo(
	tx: Pick<Prisma.TransactionClient, 'conteoInventario'>,
	tenantId: string, tipoUbicacion: CreateAjusteInput['tipoUbicacion'], ubicacionId: string,
) {
	const conteoActivo = await tx.conteoInventario.findFirst({
		where: { tenantId, tipoUbicacion, ubicacionId, estado: { in: ['BORRADOR', 'CONTEO_1', 'CONTEO_2'] } },
		select: { id: true },
	});
	if (conteoActivo) {
		throw new ActionError(
			'Hay un conteo físico activo en esta ubicación. Concilia o cancela el conteo antes de ajustar.',
			'CONTEO_ACTIVO',
		);
	}
}

/** @description Identifica el saldo observado; null representa una fila todavía inexistente. */
export function versionStockAjuste(stock: { id: string; updatedAt: Date } | null): string | null {
	return stock ? `${stock.id}:${stock.updatedAt.toISOString()}` : null;
}

/** @description Recupera solo el ajuste que corresponde exactamente al envío original. */
async function recuperarAjuste(
	tenantId: string, userId: string, input: CreateAjusteInput, operacion: OperacionMovil,
) {
	const ajuste = await prisma.ajusteInventario.findUnique({
		where: { tenantId_operacionMovilId: { tenantId, operacionMovilId: operacion.id } },
	});
	if (!ajuste) return null;
	if (ajuste.creadoPorId !== userId || ajuste.productoId !== input.productoId
		|| ajuste.tipoUbicacion !== input.tipoUbicacion || ajuste.ubicacionId !== input.ubicacionId
		|| ajuste.motivo !== input.motivo || ajuste.cantidadContada !== input.cantidadContada
		|| ajuste.versionStockMovil !== operacion.versionStock) {
		throw new ActionError('La clave ya pertenece a otro ajuste.', 'IDEMPOTENCY_CONFLICT');
	}
	return ajuste;
}

/** @description Aplica un ajuste directo y su kardex en una sola transacción. */
export async function aplicarAjuste(
	input: CreateAjusteInput, user: AuthenticatedUser, operacion?: OperacionMovil,
) {
	const tenantId = requireTenant(user);
	requireFeature(user, 'ajustes-inventario', 'ajustes de inventario');
	const { productoId, tipoUbicacion, ubicacionId, cantidadContada, motivo } = input;
	if (operacion) {
		const previo = await recuperarAjuste(tenantId, user.userId, input, operacion);
		if (previo) return previo;
	}

	const producto = await prisma.producto.findFirst({
		where: { id: productoId, tenantId },
		select: { id: true, precioCosto: true },
	});
	if (!producto) throw new ActionError('Producto no encontrado', 'NOT_FOUND');
	await validarUbicacionAjuste(prisma, tenantId, tipoUbicacion, ubicacionId);

	const ubicacion = { tenantId, productoId, tipoUbicacion, ubicacionId };
	const stock = await prisma.stockUbicacion.findUnique({
		where: { tenantId, productoId_tipoUbicacion_ubicacionId: { productoId, tipoUbicacion, ubicacionId } },
		select: { cantidad: true, id: true, updatedAt: true },
	});
	const cantidadTeorica = stock?.cantidad ?? 0;
	const diferencia = cantidadContada - cantidadTeorica;
	const costoUnitario = producto.precioCosto;

	try {
		if (operacion && versionStockAjuste(stock) !== operacion.versionStock) {
			throw new ActionError('Las existencias cambiaron. Actualiza el saldo y vuelve a contar.', 'STOCK_CAMBIO');
		}
		if (diferencia === 0) {
			throw new ActionError(
				'La cantidad contada coincide con el stock teórico; no hay diferencia que ajustar.',
				'SIN_DIFERENCIA',
			);
		}

		return await prisma.$transaction(async (tx) => {
			await validarUbicacionAjuste(tx, tenantId, tipoUbicacion, ubicacionId);
			await exigirSinConteoActivo(tx, tenantId, tipoUbicacion, ubicacionId);
			const claim = stock
				? await tx.stockUbicacion.updateMany({
					where: { ...ubicacion, cantidad: cantidadTeorica, ...(operacion ? {
						id: stock.id, updatedAt: stock.updatedAt,
					} : {}) },
					data: { cantidad: { increment: 0 } },
				})
				: await tx.stockUbicacion.createMany({ data: ubicacion, skipDuplicates: true });
			if (claim.count !== 1) {
				throw new ActionError('El stock cambió; vuelve a contar antes de ajustar.', 'CONFLICT');
			}

			const creado = await tx.ajusteInventario.create({
				data: {
					...ubicacion, motivo, cantidadTeorica, cantidadContada, diferencia, costoUnitario,
					costoTotal: new Prisma.Decimal(costoUnitario).times(diferencia).toNumber(),
					estado: 'APLICADO', creadoPorId: user.userId,
					...(operacion ? {
						operacionMovilId: operacion.id, versionStockMovil: operacion.versionStock,
					} : {}),
				},
			});

			const hojas: Array<{ ubicacionHijaId: string | null; cantidad: number }> = [];
			await upsertStockUbicacion(tx, {
				...ubicacion, modo: 'increment', delta: diferencia,
				onDetalleDelta: (ubicacionHijaId, cantidad) => hojas.push({ ubicacionHijaId, cantidad }),
			});
			if (tipoUbicacion === 'punto_venta') hojas.push({ ubicacionHijaId: null, cantidad: diferencia });
			if (hojas.reduce((sum, hoja) => sum + hoja.cantidad, 0) !== diferencia) {
				throw new ActionError('Trazabilidad del ajuste incompleta', 'STOCK_DETALLE_INCONSISTENTE');
			}
			for (const [index, hoja] of hojas.entries()) {
				await registrarMovimiento(tx, {
					...ubicacion, tipoOrigen: 'AJUSTE', origenId: creado.id, ...hoja, costoUnitario,
					secuencia: `AJUSTE-0-HOJA-${index}`, creadoPorId: user.userId,
				});
			}
			return creado;
		}, { isolationLevel: 'Serializable' });
	} catch (error) {
		if (operacion) {
			const previo = await recuperarAjuste(tenantId, user.userId, input, operacion);
			if (previo) return previo;
		}
		if (isTransactionWriteConflict(error)) {
			throw new ActionError('El saldo o conteo cambió; vuelve a consultar.', 'CONFLICT');
		}
		throw error;
	}
}
