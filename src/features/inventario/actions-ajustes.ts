'use server';

import { costoMovimientoConsistente } from '@/features/inventario/costo-movimiento';
import { revalidatePath } from 'next/cache';
import { Prisma } from '@/generated/prisma/client';

import { prisma } from '@/lib/prisma';
import { isTransactionWriteConflict } from '@/lib/db/transaction-write-conflict';
import { withAction, ActionError } from '@/lib/server-actions';
import { requireFeature, requireTenant } from '@/lib/services/tenant-scope';
import { upsertStockUbicacion } from '@/lib/services/stock-ubicacion-service';
import {
	registrarMovimiento,
	getMovimientosDeOrigen,
	revertirMovimientoKardex,
	revertirMovimientosDeOrigen,
} from '@/features/inventario/movimientos';
import {
	createAjusteSchema,
	stockParaAjusteSchema,
	tipoUbicacionSchema,
	type CreateAjusteInput,
	type StockParaAjusteInput,
} from './schemas';
import type { AuthenticatedUser } from '@/lib/auth-middleware';

async function validarUbicacionAjuste(tx: Pick<Prisma.TransactionClient, 'almacen' | 'puntoDeVenta'>,
	tenantId: string, tipo: 'almacen' | 'punto_venta', ubicacionId: string) {
	const ubicacion = tipo === 'almacen'
		? await tx.almacen.findFirst({ where: { tenantId, almacenId: ubicacionId }, select: { almacenId: true } })
		: await tx.puntoDeVenta.findFirst({ where: { tenantId, pvId: ubicacionId }, select: { pvId: true } });
	if (!ubicacion) throw new ActionError('Ubicación no encontrada', 'NOT_FOUND');
}

async function exigirSinConteoActivo(tx: Pick<Prisma.TransactionClient, 'conteoInventario'>,
	tenantId: string, tipoUbicacion: 'almacen' | 'punto_venta', ubicacionId: string) {
	const conteoActivo = await tx.conteoInventario.findFirst({
		where: {
			tenantId,
			tipoUbicacion,
			ubicacionId,
			estado: { in: ['BORRADOR', 'CONTEO_1', 'CONTEO_2'] },
		},
		select: { id: true },
	});
	if (conteoActivo) {
		throw new ActionError(
			'Hay un conteo físico activo en esta ubicación. Concilia o cancela el conteo antes de ajustar.',
			'CONTEO_ACTIVO',
		);
	}
}

/**
 * @description Consulta el stock actual de un producto en una ubicación para
 * poder previsualizar el efecto de un ajuste antes de aplicarlo.
 * `StockUbicacion` es la fuente de verdad operativa del inventario.
 * @param {StockParaAjusteInput} input - Producto y ubicación a consultar.
 * @param {AuthenticatedUser} user - Usuario autenticado.
 * @returns {Promise<{ cantidad: number; cantidadDisponible: number }>} Stock
 * de la ubicación; si el producto no tiene registro, cantidades en cero.
 */
export const getStockParaAjusteAction = withAction(
	async (input: StockParaAjusteInput, user: AuthenticatedUser) => {
		const parsed = stockParaAjusteSchema.parse(input);
		const tenantId = requireTenant(user);

		const producto = await prisma.producto.findFirst({
			where: { id: parsed.productoId, tenantId },
			select: { id: true },
		});
		if (!producto) throw new ActionError('Producto no encontrado', 'NOT_FOUND');

		await validarUbicacionAjuste(prisma, tenantId, parsed.tipoUbicacion, parsed.ubicacionId);
		const stock = await prisma.stockUbicacion.findUnique({
			where: { tenantId, productoId_tipoUbicacion_ubicacionId: { productoId: parsed.productoId,
				tipoUbicacion: parsed.tipoUbicacion, ubicacionId: parsed.ubicacionId } },
			select: { cantidad: true, cantidadDisponible: true },
		});

		return {
			cantidad: stock?.cantidad ?? 0,
			cantidadDisponible: stock?.cantidadDisponible ?? 0,
		};
	},
);

/**
 * @description Crea un ajuste unificado de inventario: calcula diferencia
 * contra el stock teórico de la ubicación, aplica el delta a
 * `StockUbicacion` y registra el movimiento valorizado en el kardex.
 * Rechaza si existe un conteo físico activo sobre la misma ubicación.
 * @param {CreateAjusteInput} input - Datos del ajuste validados por Zod.
 * @param {AuthenticatedUser} user - Usuario autenticado.
 * @returns {Promise<unknown>} Ajuste aplicado.
 */
export const createAjusteAction = withAction(
	async (input: CreateAjusteInput, user: AuthenticatedUser) => {
		const parsed = createAjusteSchema.parse(input);
		const tenantId = requireTenant(user);
		requireFeature(user, 'ajustes-inventario', 'ajustes de inventario');

		const producto = await prisma.producto.findFirst({
			where: { id: parsed.productoId, tenantId },
			select: { id: true, precioCosto: true },
		});
		if (!producto) throw new ActionError('Producto no encontrado', 'NOT_FOUND');
		await validarUbicacionAjuste(prisma, tenantId, parsed.tipoUbicacion, parsed.ubicacionId);

		const stock = await prisma.stockUbicacion.findUnique({
			where: {
				tenantId,
				productoId_tipoUbicacion_ubicacionId: {
					productoId: parsed.productoId,
					tipoUbicacion: parsed.tipoUbicacion,
					ubicacionId: parsed.ubicacionId,
				},
			},
			select: { cantidad: true },
		});
		const cantidadTeorica = stock?.cantidad ?? 0;
		const diferencia = parsed.cantidadContada - cantidadTeorica;
		if (diferencia === 0) {
			throw new ActionError(
				'La cantidad contada coincide con el stock teórico; no hay diferencia que ajustar.',
				'SIN_DIFERENCIA',
			);
		}

		const costoUnitario = producto.precioCosto; // CPP vigente en este sistema.

		const ajuste = await prisma.$transaction(async (tx: any) => {
			// El valor contado es absoluto. Reclamar la versión del agregado
			// evita sumar dos diferencias calculadas con el mismo teórico.
			await validarUbicacionAjuste(tx, tenantId, parsed.tipoUbicacion, parsed.ubicacionId);
			await exigirSinConteoActivo(tx, tenantId, parsed.tipoUbicacion, parsed.ubicacionId);
			const ubicacion = { tenantId, productoId: parsed.productoId, tipoUbicacion: parsed.tipoUbicacion, ubicacionId: parsed.ubicacionId };
			const claim = stock
				? await tx.stockUbicacion.updateMany({ where: { ...ubicacion, cantidad: cantidadTeorica }, data: { cantidad: { increment: 0 } } })
				: await tx.stockUbicacion.createMany({ data: ubicacion, skipDuplicates: true });
			if (claim.count !== 1) throw new ActionError('El stock cambió; vuelve a contar antes de ajustar.', 'CONFLICT');

			const creado = await tx.ajusteInventario.create({
				data: {
					tenantId,
					productoId: parsed.productoId,
					tipoUbicacion: parsed.tipoUbicacion,
					ubicacionId: parsed.ubicacionId,
					motivo: parsed.motivo,
					cantidadTeorica,
					cantidadContada: parsed.cantidadContada,
					diferencia,
					costoUnitario,
					costoTotal: new Prisma.Decimal(costoUnitario).times(diferencia).toNumber(),
					estado: 'APLICADO',
					creadoPorId: user.userId,
				},
			});

			const hojas: Array<{ ubicacionHijaId: string | null; cantidad: number }> = [];
			await upsertStockUbicacion(tx, { tenantId, productoId: parsed.productoId,
				tipoUbicacion: parsed.tipoUbicacion, ubicacionId: parsed.ubicacionId,
				modo: 'increment', delta: diferencia,
				onDetalleDelta: (ubicacionHijaId, cantidad) => hojas.push({ ubicacionHijaId, cantidad }) });
			if (parsed.tipoUbicacion === 'punto_venta') hojas.push({ ubicacionHijaId: null, cantidad: diferencia });
			if (hojas.reduce((sum, h) => sum + h.cantidad, 0) !== diferencia)
				throw new ActionError('Trazabilidad del ajuste incompleta', 'STOCK_DETALLE_INCONSISTENTE');
			for (const [n, hoja] of hojas.entries()) {
				await registrarMovimiento(tx, { tenantId, productoId: parsed.productoId, tipoOrigen: 'AJUSTE',
					origenId: creado.id, tipoUbicacion: parsed.tipoUbicacion, ubicacionId: parsed.ubicacionId,
					...hoja, costoUnitario, secuencia: `AJUSTE-0-HOJA-${n}`, creadoPorId: user.userId });
			}

			return creado;
		}, { isolationLevel: 'Serializable' }).catch(error => {
			if (isTransactionWriteConflict(error)) throw new ActionError('El saldo o conteo cambió; vuelve a consultar.', 'CONFLICT');
			throw error;
		});

		revalidatePath('/busy/inventario/ajustes');
		revalidatePath('/busy/inventario/kardex');
		return ajuste;
	},
);

/**
 * @description Anula un ajuste aplicado: revierte el stock y compensa el
 * kardex con el costo histórico de la línea original. Nunca edita el kardex.
 * @param {string} ajusteId - ID del ajuste a anular.
 * @param {AuthenticatedUser} user - Usuario autenticado.
 * @returns {Promise<unknown>} Resultado de la anulación.
 */
export const anularAjusteAction = withAction(
	async (ajusteId: string, user: AuthenticatedUser) => {
		if (!ajusteId) throw new ActionError('Ajuste requerido', 'VALIDATION_ERROR');
		const tenantId = requireTenant(user);
		requireFeature(user, 'ajustes-inventario', 'anular ajustes de inventario');

		const ajuste = await prisma.ajusteInventario.findFirst({
			where: { id: ajusteId, tenantId },
		});
		if (!ajuste) throw new ActionError('Ajuste no encontrado', 'NOT_FOUND');
		if (ajuste.origenMermaId || ajuste.origenValeId || ajuste.origenConteoId)
			throw new ActionError('El ajuste pertenece a otro documento; anúlalo desde su flujo de origen.', 'AJUSTE_DERIVADO');
		if (ajuste.estado !== 'APLICADO') {
			throw new ActionError(
				`El ajuste está en estado ${ajuste.estado}; solo se anulan ajustes aplicados.`,
				'AJUSTE_NO_ANULABLE',
			);
		}
		const tipoUbicacion = tipoUbicacionSchema.parse(ajuste.tipoUbicacion);

		await prisma.$transaction(async (tx) => {
			// La actualización condicional serializa anulaciones y se revierte
			// junto con el stock y el kardex si falla algún paso.
			const { count } = await tx.ajusteInventario.updateMany({
				where: { id: ajuste.id, tenantId, estado: 'APLICADO', origenMermaId: null, origenValeId: null, origenConteoId: null },
				data: { estado: 'ANULADO' },
			});
			if (count !== 1) {
				throw new ActionError('El ajuste dejó de estar aplicado.', 'AJUSTE_NO_ANULABLE');
			}

			const producto = await tx.producto.findFirst({ where: { id: ajuste.productoId, tenantId }, select: { id: true } });
			if (!producto) throw new ActionError('Producto no encontrado', 'NOT_FOUND');
			await validarUbicacionAjuste(tx, tenantId, tipoUbicacion, ajuste.ubicacionId);
			await exigirSinConteoActivo(tx, tenantId, tipoUbicacion, ajuste.ubicacionId);
			const filtros = { tenantId, tipoOrigen: 'AJUSTE' as const, origenId: ajuste.id };
			const originales = await getMovimientosDeOrigen(tx, filtros);
			const exacta = /^AJUSTE-0-HOJA-\d+$/;
			if (originales.some(m => exacta.test(m.secuencia) || exacta.test(m.secuencia.replace(/^REV-/, '')))) {
				// No confiar en el General asignado automáticamente por Kardex legacy.
				if (originales.some(m => !exacta.test(m.secuencia) || m.productoId !== ajuste.productoId ||
					m.tipoUbicacion !== tipoUbicacion || m.ubicacionId !== ajuste.ubicacionId ||
					(tipoUbicacion === 'almacen') !== Boolean(m.ubicacionHijaId) ||
					!Number.isSafeInteger(m.cantidad) || Math.sign(m.cantidad) !== Math.sign(ajuste.diferencia) ||
					m.costoUnitario !== Number(ajuste.costoUnitario) || !costoMovimientoConsistente(m.cantidad, m.costoUnitario, m.costoTotal)) ||
					originales.reduce((sum, m) => sum + m.cantidad, 0) !== ajuste.diferencia)
					throw new ActionError('Trazabilidad del ajuste inconsistente', 'STOCK_DETALLE_INCONSISTENTE');
				for (const m of originales.sort((a,b) => (a.ubicacionHijaId ?? '').localeCompare(b.ubicacionHijaId ?? ''))) {
					await upsertStockUbicacion(tx, { tenantId, productoId: ajuste.productoId, tipoUbicacion,
						ubicacionId: ajuste.ubicacionId, ubicacionHijaId: m.ubicacionHijaId, modo: 'increment',
						delta: -m.cantidad });
					await revertirMovimientoKardex(tx, { ...filtros, productoId: ajuste.productoId, tipoUbicacion,
						ubicacionId: ajuste.ubicacionId, ubicacionHijaId: m.ubicacionHijaId, cantidad: m.cantidad,
						costoUnitario: m.costoUnitario, secuencia: m.secuencia, creadoPorId: user.userId });
				}
			} else {
				// La hoja explícita del ajuste antiguo sigue siendo la autoridad.
				await revertirMovimientosDeOrigen(tx, { ...filtros, creadoPorId: user.userId });
				await upsertStockUbicacion(tx, { tenantId, productoId: ajuste.productoId, tipoUbicacion,
					ubicacionId: ajuste.ubicacionId, ubicacionHijaId: ajuste.ubicacionHijaId,
					modo: 'increment', delta: -ajuste.diferencia });
			}
		}, { isolationLevel: 'Serializable' }).catch(async error => {
			if (!isTransactionWriteConflict(error)) throw error;
			const actual = await prisma.ajusteInventario.findFirst({ where: { id: ajuste.id, tenantId }, select: { estado: true } });
			if (actual?.estado !== 'APLICADO') throw new ActionError('El ajuste dejó de estar aplicado.', 'AJUSTE_NO_ANULABLE');
			throw new ActionError('El saldo o conteo cambió; vuelve a consultar.', 'CONFLICT');
		});

		revalidatePath('/busy/inventario/ajustes');
		return { id: ajuste.id, estado: 'ANULADO' };
	},
);

/**
 * @description Lista los ajustes del tenant con filtros básicos.
 */
export const getAjustesAction = withAction(
	async (
		input: { productoId?: string; motivo?: string; estado?: string; page?: number; limit?: number },
		user: AuthenticatedUser,
	) => {
		const tenantId = requireTenant(user);
		const page = Math.max(1, input.page ?? 1);
		const limit = Math.min(100, Math.max(1, input.limit ?? 20));

		const where: Record<string, unknown> = { tenantId };
		if (input.productoId) where.productoId = input.productoId;
		if (input.motivo) where.motivo = input.motivo;
		if (input.estado) where.estado = input.estado;

		const [items, total] = await Promise.all([
			prisma.ajusteInventario.findMany({
				where,
				orderBy: { createdAt: 'desc' },
				skip: (page - 1) * limit,
				take: limit,
			}),
			prisma.ajusteInventario.count({ where }),
		]);

		return { items, total, page, limit };
	},
);
