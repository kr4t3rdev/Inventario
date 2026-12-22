'use server';

import { z } from 'zod';
import { revalidatePath } from 'next/cache';

import { prisma } from '@/lib/prisma';
import { isTransactionWriteConflict } from '@/lib/db/transaction-write-conflict';
import { withAction, ActionError } from '@/lib/server-actions';
import { requireFeature, requireTenant } from '@/lib/services/tenant-scope';
import { upsertStockUbicacion } from '@/lib/services/stock-ubicacion-service';
import { registrarMovimiento } from '@/features/inventario/movimientos';
import {
	conciliarConteoSchema,
	iniciarConteoSchema,
	registrarConteoSchema,
	tipoUbicacionSchema,
	type ConciliarConteoInput,
	type IniciarConteoInput,
	type RegistrarConteoInput,
} from './schemas';
import type { AuthenticatedUser } from '@/lib/auth-middleware';
import { Prisma } from '@/generated/prisma/client';

async function validarUbicacionConteo(tx: Pick<Prisma.TransactionClient, 'almacen' | 'puntoDeVenta' | 'ubicacion'>,
	tenantId: string, tipo: 'almacen' | 'punto_venta', ubicacionId: string, hojaId?: string | null) {
	const ubicacion = tipo === 'almacen'
		? await tx.almacen.findFirst({ where: { tenantId, almacenId: ubicacionId }, select: { almacenId: true } })
		: await tx.puntoDeVenta.findFirst({ where: { tenantId, pvId: ubicacionId }, select: { pvId: true } });
	if (!ubicacion) throw new ActionError('Ubicación no encontrada', 'NOT_FOUND');
	if (hojaId && (tipo !== 'almacen' || !await tx.ubicacion.findFirst({
		where: { id: hojaId, tenantId, almacenId: ubicacionId, children: { none: {} } },
		select: { id: true },
	}))) throw new ActionError('Ubicación hija no encontrada', 'NOT_FOUND');
}

type SaldoConteo = { productoId: string; cantidad: number; cantidadReservada: number };

/** No atribuir saldo legado de almacén a una hoja sin evidencia completa. */
async function obtenerDetalleConteo(tx: Prisma.TransactionClient, tenantId: string,
	almacenId: string, hojaId: string, agregados: SaldoConteo[]) {
	const detalles = await tx.stockUbicacionDetalle.findMany({
		where: { tenantId, almacenId },
		select: { productoId: true, ubicacionHijaId: true, cantidad: true, cantidadReservada: true },
	});
	const pendientes = new Map(agregados.map(s => [s.productoId, {
		cantidad: s.cantidad, reservada: s.cantidadReservada,
	}]));
	for (const d of detalles) {
		const saldo = pendientes.get(d.productoId) ?? { cantidad: 0, reservada: 0 };
		saldo.cantidad -= d.cantidad;
		saldo.reservada -= d.cantidadReservada;
		pendientes.set(d.productoId, saldo);
	}
	if ([...pendientes.values()].some(s => s.cantidad !== 0 || s.reservada !== 0)) {
		throw new ActionError('El almacén tiene saldos o reservas sin desglose fiable por hoja. Reconcilia el desglose antes de contar.', 'STOCK_DETALLE_INCONSISTENTE');
	}
	return detalles.filter(d => d.ubicacionHijaId === hojaId);
}

/** Bloquea saldos físicos existentes sin actualizar los journals de stock. */
async function comprobarTeoricoVigente(tx: Prisma.TransactionClient,
	tenantId: string, tipoUbicacion: 'almacen' | 'punto_venta',
	conteo: { ubicacionId: string; ubicacionHijaId: string | null; createdAt: Date },
	lineas: Array<{ productoId: string; teorico: number }>) {
	const ubicacionId = conteo.ubicacionId;
	const agregados = await tx.$queryRaw<SaldoConteo[]>`
		SELECT "productoId", "cantidad", "cantidadReservada" FROM "StockUbicacion"
		WHERE "tenantId" = ${tenantId} AND "tipoUbicacion" = ${tipoUbicacion} AND "ubicacionId" = ${ubicacionId}
		ORDER BY "productoId" FOR UPDATE`;
	const actuales = conteo.ubicacionHijaId
		? await obtenerDetalleConteo(tx, tenantId, ubicacionId, conteo.ubicacionHijaId, agregados)
		: agregados;
	const cantidades = new Map(actuales.map(s => [s.productoId, s.cantidad]));
	const cambio = await tx.stockMoveLine.findFirst({
		where: {
			tenantId, tipoUbicacion, ubicacionId, createdAt: { gte: conteo.createdAt },
			// Una venta legacy de almacén no garantiza la hoja real.
			...(conteo.ubicacionHijaId ? {
				OR: [{ ubicacionHijaId: conteo.ubicacionHijaId }, { ubicacionHijaId: null }, { tipoOrigen: 'VENTA' }],
			} : {}),
		},
		select: { id: true },
	});
	if (cambio || lineas.some(l => (cantidades.get(l.productoId) ?? 0) !== l.teorico)) {
		throw new ActionError('Hubo movimientos durante el conteo. Cancélalo y realiza un nuevo conteo.', 'CONTEO_OBSOLETO');
	}
	// Si una línea sin saldo necesita un ajuste positivo, el upsert debe partir
	// de cero reclamado; no puede sumar contra un saldo insertado por otro escritor.
	return new Set(agregados.map(s => s.productoId));
}

/**
 * @description Inicia un conteo físico en una ubicación: crea el documento
 * en estado BORRADOR con una línea por cada producto con stock teórico allí.
 * @param {IniciarConteoInput} input - Ubicación a contar.
 * @param {AuthenticatedUser} user - Usuario autenticado.
 * @returns {Promise<unknown>} Conteo creado.
 */
export const iniciarConteoAction = withAction(
	async (input: IniciarConteoInput, user: AuthenticatedUser) => {
		const parsed = iniciarConteoSchema.parse(input);
		const tenantId = requireTenant(user);
		requireFeature(user, 'conteo-fisico', 'iniciar conteos físicos');
		if (parsed.ubicacionHijaId) {
			requireFeature(user, 'ubicaciones-avanzadas', 'contar por ubicaciones avanzadas');
			if (parsed.tipoUbicacion !== 'almacen') {
				throw new ActionError(
					'Las ubicaciones hijas pertenecen a un almacén.',
					'UBICACION_HIJA_REQUIERE_ALMACEN',
				);
			}
		}

		// Check y creación deben compartir una transacción serializable:
		// dos aperturas con lecturas vacías no pueden confirmar ambas.
		return prisma.$transaction(async (tx: Prisma.TransactionClient) => {
			await validarUbicacionConteo(tx, tenantId, parsed.tipoUbicacion, parsed.ubicacionId, parsed.ubicacionHijaId);
			const activo = await tx.conteoInventario.findFirst({
				where: {
					tenantId,
					tipoUbicacion: parsed.tipoUbicacion,
					ubicacionId: parsed.ubicacionId,
					...(parsed.ubicacionHijaId ? {
						OR: [{ ubicacionHijaId: null }, { ubicacionHijaId: parsed.ubicacionHijaId }],
					} : {}),
					estado: { in: ['BORRADOR', 'CONTEO_1', 'CONTEO_2'] },
				},
				select: { id: true },
			});
			if (activo) throw new ActionError('Ya existe un conteo activo que cubre esta ubicación.', 'CONTEO_ACTIVO');
			const conteo = await tx.conteoInventario.create({
				data: {
					tenantId,
					tipoUbicacion: parsed.tipoUbicacion,
					ubicacionId: parsed.ubicacionId,
					ubicacionHijaId: parsed.ubicacionHijaId ?? null,
					observaciones: parsed.observaciones ?? null,
					estado: 'BORRADOR',
					iniciadoPorId: user.userId,
				},
			});

			const agregados = await tx.stockUbicacion.findMany({
				where: { tenantId, tipoUbicacion: parsed.tipoUbicacion, ubicacionId: parsed.ubicacionId },
				select: { productoId: true, cantidad: true, cantidadReservada: true },
			});
			const [stock, productos] = await Promise.all([
				parsed.ubicacionHijaId
					? obtenerDetalleConteo(tx, tenantId, parsed.ubicacionId, parsed.ubicacionHijaId, agregados)
					: agregados,
				tx.producto.findMany({
					where: { tenantId },
					select: { id: true },
				}),
			]);

			if (productos.length > 0) {
				const stockPorProducto = new Map(
					stock.map((s: { productoId: string; cantidad: number }) => [
						s.productoId,
						s.cantidad,
					]),
				);
				await tx.conteoLinea.createMany({
					data: productos.map((producto: { id: string }) => ({
						conteoId: conteo.id,
						tenantId,
						productoId: producto.id,
						teorico: stockPorProducto.get(producto.id) ?? 0,
					})),
				});
			}

			return conteo;
		}, { isolationLevel: 'Serializable' }).catch((error: unknown) => {
			if (isTransactionWriteConflict(error)) {
				throw new ActionError('La ubicación cambió durante la apertura; vuelve a consultar los conteos.', 'CONFLICT');
			}
			throw error;
		});
	},
);

/**
 * @description Registra la primera o segunda captura ciega del conteo.
 * La segunda captura exige un usuario distinto al de la primera.
 * @param {RegistrarConteoInput} input - Líneas capturadas sin ver el teórico.
 * @param {AuthenticatedUser} user - Usuario autenticado.
 * @returns {Promise<unknown>} Conteo actualizado.
 */
export const registrarConteoAction = withAction(
	async (input: RegistrarConteoInput, user: AuthenticatedUser) => {
		const parsed = registrarConteoSchema.parse(input);
		const tenantId = requireTenant(user);
		requireFeature(user, 'conteo-fisico', 'registrar capturas de conteo');

		const conteo = await prisma.conteoInventario.findFirst({
			where: { id: parsed.conteoId, tenantId },
		});
		if (!conteo) throw new ActionError('Conteo no encontrado', 'NOT_FOUND');
		if (!['BORRADOR', 'CONTEO_1'].includes(conteo.estado)) {
			throw new ActionError(
				`El conteo está en estado ${conteo.estado} y no acepta capturas.`,
				'ESTADO_INVALIDO',
			);
		}

		const esSegundaCaptura = conteo.estado === 'CONTEO_1';

		return prisma.$transaction(async (tx: Prisma.TransactionClient) => {
			const estado = esSegundaCaptura ? 'CONTEO_2' : 'CONTEO_1';
			const { count } = await tx.conteoInventario.updateMany({
				where: { id: conteo.id, tenantId, estado: conteo.estado },
				data: { estado },
			});
			if (count !== 1) {
				throw new ActionError('El conteo cambió de estado antes de registrar la captura.', 'ESTADO_INVALIDO');
			}

			await validarUbicacionConteo(tx, tenantId, tipoUbicacionSchema.parse(conteo.tipoUbicacion),
				conteo.ubicacionId, conteo.ubicacionHijaId);
			const previas = await tx.conteoLinea.findMany({
				where: { conteoId: conteo.id },
				select: { tenantId: true, productoId: true, usuario1Id: true, conteo1: true },
			});
			const idsEsperados = new Set<string>(
				previas.map((linea: { productoId: string }) => linea.productoId),
			);
			const productos = await tx.producto.findMany({
				where: { tenantId, id: { in: [...idsEsperados] } }, select: { id: true },
			});
			const idsValidos = new Set(productos.map(p => p.id));
			if (previas.some(l => l.tenantId !== tenantId || !idsValidos.has(l.productoId))) {
				throw new ActionError('El conteo contiene referencias de producto inválidas.', 'NOT_FOUND');
			}
			const idsRecibidos = new Set<string>(parsed.lineas.map((linea) => linea.productoId));

			if (idsRecibidos.size !== parsed.lineas.length) {
				throw new ActionError(
					'Cada producto debe aparecer una sola vez.',
					'PRODUCTO_DUPLICADO',
				);
			}
			if ([...idsRecibidos].some((productoId) => !idsEsperados.has(productoId))) {
				throw new ActionError(
					'La captura incluye un producto fuera del conteo.',
					'PRODUCTO_FUERA_CONTEO',
				);
			}
			if ([...idsEsperados].some((productoId) => !idsRecibidos.has(productoId))) {
				throw new ActionError(
					'Debes capturar todos los productos del conteo.',
					'CAPTURA_INCOMPLETA',
				);
			}

			if (esSegundaCaptura) {
				if (previas.some(l => l.conteo1 === null || !l.usuario1Id)) {
					throw new ActionError('Falta la primera captura completa.', 'CAPTURA_INCOMPLETA');
				}
				const idsPrimerUsuario = new Set(
					previas.map(l => l.usuario1Id).filter(Boolean),
				);
				if (idsPrimerUsuario.has(user.userId)) {
					throw new ActionError(
						'La segunda captura debe registrarla una persona distinta a la primera.',
						'MISMO_CONTADOR',
					);
				}
			}

			for (const linea of parsed.lineas) {
				const actualizada = await tx.conteoLinea.updateMany({
					where: { conteoId: conteo.id, tenantId, productoId: linea.productoId },
					data: esSegundaCaptura
						? { conteo2: linea.cantidad, usuario2Id: user.userId }
						: { conteo1: linea.cantidad, usuario1Id: user.userId },
				});
				if (actualizada.count !== 1) throw new ActionError('La línea de conteo cambió.', 'CONFLICT');
			}

			return tx.conteoInventario.findFirstOrThrow({ where: { id: conteo.id, tenantId } });
		});
	},
);

/**
 * @description Concilia un conteo en CONTEO_2: para cada línea resuelve el
 * valor final (de `finales`, o el valor coincidente de ambas capturas) y
 * genera un ajuste + movimiento de kardex por cada varianza.
 * @param {ConciliarConteoInput} input - Valores finales por producto.
 * @param {AuthenticatedUser} user - Usuario autenticado.
 * @returns {Promise<unknown>} Resumen de varianzas y estado final.
 */
export const conciliarConteoAction = withAction(
	async (input: ConciliarConteoInput, user: AuthenticatedUser) => {
		const parsed = conciliarConteoSchema.parse(input);
		const tenantId = requireTenant(user);
		requireFeature(user, 'conteo-fisico', 'conciliar conteos físicos');

		const conteo = await prisma.conteoInventario.findFirst({
			where: { id: parsed.conteoId, tenantId },
		});
		if (!conteo) throw new ActionError('Conteo no encontrado', 'NOT_FOUND');
		if (conteo.estado !== 'CONTEO_2') {
			throw new ActionError(
				`El conteo está en estado ${conteo.estado}; se concilia solo en CONTEO_2.`,
				'ESTADO_INVALIDO',
			);
		}
		const tipoUbicacion = tipoUbicacionSchema.parse(conteo.tipoUbicacion);

		return prisma.$transaction(async (tx: any) => {
			// Reclamar la cabecera antes de modificar líneas, existencias o el Kardex.
			// Si algo falla, la transición se revierte con los demás cambios.
			const { count } = await tx.conteoInventario.updateMany({
				where: { id: conteo.id, tenantId, estado: 'CONTEO_2' },
				data: { estado: 'AJUSTADO', conciliadoPorId: user.userId, conciliadoAt: new Date() },
			});
			if (count !== 1) {
				throw new ActionError('El conteo cambió de estado antes de conciliar.', 'ESTADO_INVALIDO');
			}

			await validarUbicacionConteo(tx, tenantId, tipoUbicacion, conteo.ubicacionId, conteo.ubicacionHijaId);
			const lineas = await tx.conteoLinea.findMany({
				where: { conteoId: conteo.id },
			});
			const productos = await tx.producto.findMany({
				where: { tenantId, id: { in: lineas.map((linea: { productoId: string }) => linea.productoId) } },
				select: { id: true, precioCosto: true },
			});
			const precios = new Map<string, number>(productos.map((p: { id: string; precioCosto: number }) => [p.id, p.precioCosto]));
			if (lineas.some((linea: { tenantId: string; productoId: string }) =>
				linea.tenantId !== tenantId || !precios.has(linea.productoId))) {
				throw new ActionError('El conteo contiene referencias de producto inválidas.', 'NOT_FOUND');
			}

			if (lineas.some((l: { conteo1: number | null; conteo2: number | null }) => l.conteo1 === null || l.conteo2 === null)) {
				throw new ActionError('Se necesitan las dos capturas antes de conciliar.', 'CAPTURA_INCOMPLETA');
			}

			const finalesPorProducto = new Map(
				parsed.finales.map((f) => [f.productoId, f.contadoFinal]),
			);

			if (finalesPorProducto.size !== parsed.finales.length) {
				throw new ActionError('Cada producto debe aparecer una sola vez.', 'PRODUCTO_DUPLICADO');
			}
			const idsEsperados = new Set(lineas.map((linea: { productoId: string }) => linea.productoId));
			if ([...finalesPorProducto.keys()].some(id => !idsEsperados.has(id))) {
				throw new ActionError('El valor final incluye un producto fuera del conteo.', 'PRODUCTO_FUERA_CONTEO');
			}

			const agregados = await comprobarTeoricoVigente(tx, tenantId, tipoUbicacion, conteo, lineas);

			for (const linea of lineas) {
				let fin = finalesPorProducto.get(linea.productoId);
				if (fin === undefined) {
					if (linea.conteo1 !== null && linea.conteo1 === linea.conteo2) {
						fin = linea.conteo1;
					} else {
						throw new ActionError(
							`El producto ${linea.productoId} tiene capturas distintas y requiere un valor final reconciliado.`,
							'VARIANZA_SIN_RESOLVER',
						);
					}
				}
				await tx.conteoLinea.update({
					where: { id: linea.id },
					data: { contadoFinal: fin },
				});
			}

			let ajustes = 0;
			for (const linea of lineas) {
				const fin = finalesPorProducto.get(linea.productoId) ??
					linea.conteo1!; // ya validado arriba
				const diferencia = fin - linea.teorico;
				if (diferencia === 0) continue;

				if (!agregados.has(linea.productoId)) {
					const claim = await tx.stockUbicacion.createMany({
						data: { tenantId, productoId: linea.productoId, tipoUbicacion, ubicacionId: conteo.ubicacionId },
						skipDuplicates: true,
					});
					if (claim.count !== 1) throw new ActionError('El saldo cambió; vuelve a contar.', 'CONTEO_OBSOLETO');
				}

				const costoUnitario = precios.get(linea.productoId)!;

				const ajuste = await tx.ajusteInventario.create({
					data: {
						tenantId,
						productoId: linea.productoId,
						tipoUbicacion,
						ubicacionId: conteo.ubicacionId,
						ubicacionHijaId: conteo.ubicacionHijaId,
						motivo: 'ERROR_CONTEO',
						cantidadTeorica: linea.teorico,
						cantidadContada: fin,
						diferencia,
						costoUnitario,
						costoTotal: new Prisma.Decimal(costoUnitario).times(diferencia).toNumber(),
						estado: 'APLICADO',
						origenConteoId: conteo.id,
						creadoPorId: user.userId,
					},
				});

				await tx.conteoLinea.update({
					where: { id: linea.id },
					data: { ajusteId: ajuste.id },
				});

				const hojas: Array<{ ubicacionHijaId: string | null; cantidad: number }> = [];
				await upsertStockUbicacion(tx, {
					tenantId,
					productoId: linea.productoId,
					tipoUbicacion,
					ubicacionId: conteo.ubicacionId,
					ubicacionHijaId: conteo.ubicacionHijaId,
					modo: 'increment',
					delta: diferencia,
					onDetalleDelta: (ubicacionHijaId, cantidad) => hojas.push({ ubicacionHijaId, cantidad }),
				});
				if (tipoUbicacion === 'punto_venta') hojas.push({ ubicacionHijaId: null, cantidad: diferencia });
				if (hojas.reduce((sum, hoja) => sum + hoja.cantidad, 0) !== diferencia) {
					throw new ActionError('Trazabilidad del conteo incompleta.', 'STOCK_DETALLE_INCONSISTENTE');
				}
				for (const [n, hoja] of hojas.entries()) {
					await registrarMovimiento(tx, {
						tenantId,
						productoId: linea.productoId,
						tipoOrigen: 'CONTEO',
						origenId: conteo.id,
						tipoUbicacion,
						ubicacionId: conteo.ubicacionId,
						...hoja,
						costoUnitario,
						secuencia: `CONTEO-${linea.id}-HOJA-${n}`,
						creadoPorId: user.userId,
					});
				}

				ajustes++;
			}

			return { ajustes, estado: 'AJUSTADO' };
		});
	},
);

const cancelarConteoSchema = z.object({ conteoId: z.string().min(1) });

/**
 * @description Lista conteos del tenant (orden más reciente primero).
 * @param {{ estado?: string; limit?: number }} input - Filtros básicos.
 * @param {AuthenticatedUser} user - Usuario autenticado.
 * @returns {Promise<unknown>} Conteos con tenantId del contexto.
 */
export const getConteosAction = withAction(
	async (input: { estado?: string; limit?: number }, user: AuthenticatedUser) => {
		const tenantId = requireTenant(user);
		const where: Record<string, unknown> = { tenantId };
		if (input?.estado) where.estado = input.estado;
		return prisma.conteoInventario.findMany({
			where,
			orderBy: { createdAt: 'desc' },
			take: Math.min(200, input?.limit ?? 50),
		});
	},
);

/**
 * @description Obtiene los productos del conteo sin revelar el teórico durante
 * las pasadas ciegas. Solo en conciliación devuelve los valores de ambas pasadas.
 * @param {{ conteoId: string }} input - Conteo consultado.
 * @param {AuthenticatedUser} user - Usuario autenticado.
 * @returns {Promise<unknown>} Productos disponibles para captura o conciliación.
 */
export const getConteoLineasAction = withAction(
	async (input: { conteoId: string }, user: AuthenticatedUser) => {
		const tenantId = requireTenant(user);
		requireFeature(user, 'conteo-fisico', 'consultar líneas de conteo');
		const conteo = await prisma.conteoInventario.findFirst({
			where: { id: input.conteoId, tenantId },
			select: { id: true, estado: true },
		});
		if (!conteo) throw new ActionError('Conteo no encontrado', 'NOT_FOUND');

		const lineas = await prisma.conteoLinea.findMany({
			where: { conteoId: conteo.id },
			orderBy: { productoId: 'asc' },
			select: { tenantId: true, productoId: true, conteo1: true, conteo2: true },
		});
		const idsProducto = lineas.map((linea: { productoId: string }) => linea.productoId);
		const productos = await prisma.producto.findMany({
			where: { tenantId, id: { in: idsProducto } },
			select: { id: true, nombre: true, codigoInterno: true, codigoNegocio: true },
		});
		const productosPorId = new Map(productos.map((producto: any) => [producto.id, producto]));

		if (lineas.some(l => l.tenantId !== tenantId || !productosPorId.has(l.productoId))) {
			throw new ActionError('El conteo contiene referencias de producto inválidas.', 'NOT_FOUND');
		}

		return {
			estado: conteo.estado,
			lineas: lineas.map((linea: any) => {
				const producto = productosPorId.get(linea.productoId);
				return {
					productoId: linea.productoId,
					nombre: producto?.nombre ?? linea.productoId,
					codigoInterno: producto?.codigoInterno ?? null,
					codigoNegocio: producto?.codigoNegocio ?? null,
					...(conteo.estado === 'CONTEO_2'
						? { conteo1: linea.conteo1, conteo2: linea.conteo2 }
						: {}),
				};
			}),
		};
	},
);

/**
 * @description Cancela un conteo que aún no genera ajustes.
 * @param {{ conteoId: string }} input - Conteo a cancelar.
 * @param {AuthenticatedUser} user - Usuario autenticado.
 * @returns {Promise<unknown>} Conteo cancelado.
 */
export const cancelarConteoAction = withAction(
	async (input: { conteoId: string }, user: AuthenticatedUser) => {
		const parsed = cancelarConteoSchema.parse(input);
		const tenantId = requireTenant(user);
		requireFeature(user, 'conteo-fisico', 'cancelar conteos físicos');

		const conteo = await prisma.conteoInventario.findFirst({
			where: { id: parsed.conteoId, tenantId },
		});
		if (!conteo) throw new ActionError('Conteo no encontrado', 'NOT_FOUND');
		if (!['BORRADOR', 'CONTEO_1', 'CONTEO_2'].includes(conteo.estado)) {
			throw new ActionError(
				`El conteo ya fue ${conteo.estado}; no se puede cancelar.`,
				'ESTADO_INVALIDO',
			);
		}

		const { count } = await prisma.conteoInventario.updateMany({
			where: { id: conteo.id, tenantId, estado: { in: ['BORRADOR', 'CONTEO_1', 'CONTEO_2'] } },
			data: { estado: 'CANCELADO' },
		});
		if (count !== 1) {
			throw new ActionError('El conteo cambió de estado antes de cancelar.', 'ESTADO_INVALIDO');
		}

		revalidatePath('/busy/inventario/conteos');
		return { id: conteo.id, estado: 'CANCELADO' };
	},
);
