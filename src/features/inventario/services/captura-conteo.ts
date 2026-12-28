import { createHash } from 'node:crypto';
import type { Prisma } from '@/generated/prisma/client';
import type { AuthenticatedUser } from '@/lib/auth-middleware';
import { prisma } from '@/lib/prisma';
import { ActionError } from '@/lib/server-actions';
import { requireFeature, requireTenant } from '@/lib/services/tenant-scope';
import { tipoUbicacionSchema, type RegistrarConteoInput } from '../schemas';

/** @description Comprueba que la ubicación y su hoja pertenecen a la empresa. */
export async function validarUbicacionConteo(
	tx: Pick<Prisma.TransactionClient, 'almacen' | 'puntoDeVenta' | 'ubicacion'>,
	tenantId: string, tipo: 'almacen' | 'punto_venta', ubicacionId: string, hojaId?: string | null,
) {
	const ubicacion = tipo === 'almacen'
		? await tx.almacen.findFirst({ where: { tenantId, almacenId: ubicacionId }, select: { almacenId: true } })
		: await tx.puntoDeVenta.findFirst({ where: { tenantId, pvId: ubicacionId }, select: { pvId: true } });
	if (!ubicacion) throw new ActionError('Ubicación no encontrada', 'NOT_FOUND');
	if (hojaId && (tipo !== 'almacen' || !await tx.ubicacion.findFirst({
		where: { id: hojaId, tenantId, almacenId: ubicacionId, children: { none: {} } },
		select: { id: true },
	}))) throw new ActionError('Ubicación hija no encontrada', 'NOT_FOUND');
}

interface CapturaMovil {
	clave: string;
	pasada: 1 | 2;
}

/** @description Comparte las reglas de la pasada ciega entre web y móvil. */
export async function registrarCapturaConteo(
	input: RegistrarConteoInput, user: AuthenticatedUser, movil?: CapturaMovil,
) {
	const tenantId = requireTenant(user);
	requireFeature(user, 'conteo-fisico', 'registrar capturas de conteo');
	const conteo = await prisma.conteoInventario.findFirst({
		where: { id: input.conteoId, tenantId },
	});
	if (!conteo) throw new ActionError('Conteo no encontrado', 'NOT_FOUND');
	const pasada = conteo.estado === 'CONTEO_1' ? 2 : 1;
	if (!['BORRADOR', 'CONTEO_1'].includes(conteo.estado) || (movil && movil.pasada !== pasada)) {
		throw new ActionError(movil
			? 'La pasada descargada ya no está disponible.'
			: `El conteo está en estado ${conteo.estado} y no acepta capturas.`, 'ESTADO_INVALIDO');
	}
	const segunda = pasada === 2;

	return prisma.$transaction(async (tx) => {
		const estado = segunda ? 'CONTEO_2' : 'CONTEO_1';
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
		const idsEsperados = new Set(previas.map((linea) => linea.productoId));
		const productos = await tx.producto.findMany({
			where: { tenantId, id: { in: [...idsEsperados] } }, select: { id: true },
		});
		const idsValidos = new Set(productos.map((producto) => producto.id));
		if (previas.some((linea) => linea.tenantId !== tenantId || !idsValidos.has(linea.productoId))) {
			throw new ActionError('El conteo contiene referencias de producto inválidas.', 'NOT_FOUND');
		}

		const idsRecibidos = new Set(input.lineas.map((linea) => linea.productoId));
		if (idsRecibidos.size !== input.lineas.length) {
			throw new ActionError('Cada producto debe aparecer una sola vez.', 'PRODUCTO_DUPLICADO');
		}
		if ([...idsRecibidos].some((productoId) => !idsEsperados.has(productoId))) {
			throw new ActionError('La captura incluye un producto fuera del conteo.', 'PRODUCTO_FUERA_CONTEO');
		}
		if ([...idsEsperados].some((productoId) => !idsRecibidos.has(productoId))) {
			throw new ActionError('Debes capturar todos los productos del conteo.', 'CAPTURA_INCOMPLETA');
		}
		if (segunda) {
			if (previas.some((linea) => linea.conteo1 === null || !linea.usuario1Id)) {
				throw new ActionError('Falta la primera captura completa.', 'CAPTURA_INCOMPLETA');
			}
			if (previas.some((linea) => linea.usuario1Id === user.userId)) {
				throw new ActionError(
					'La segunda captura debe registrarla una persona distinta a la primera.', 'MISMO_CONTADOR',
				);
			}
		}

		for (const linea of input.lineas) {
			const actualizada = await tx.conteoLinea.updateMany({
				where: { conteoId: conteo.id, tenantId, productoId: linea.productoId },
				data: segunda
					? { conteo2: linea.cantidad, usuario2Id: user.userId }
					: { conteo1: linea.cantidad, usuario1Id: user.userId },
			});
			if (actualizada.count !== 1) throw new ActionError('La línea de conteo cambió.', 'CONFLICT');
		}

		if (movil) {
			await tx.conteoMovilRecibo.create({
				data: { tenantId, userId: user.userId, clave: movil.clave, conteoId: conteo.id,
					pasada: movil.pasada, huella: huellaCaptura(input, movil.pasada) },
			});
		}
		return tx.conteoInventario.findFirstOrThrow({ where: { id: conteo.id, tenantId } });
	});
}

/** @description Identifica la captura incluso si la solicitud reordena las líneas. */
function huellaCaptura(input: RegistrarConteoInput, pasada: 1 | 2) {
	const lineas = input.lineas.map(({ productoId, cantidad }) => [productoId, cantidad]);
	lineas.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
	return createHash('sha256').update(JSON.stringify([input.conteoId, pasada, lineas])).digest('hex');
}

/** @description Registra una pasada fija o recupera su recibo tras perder la respuesta. */
export async function sincronizarCapturaConteo(
	input: RegistrarConteoInput, user: AuthenticatedUser, movil: CapturaMovil,
) {
	const tenantId = requireTenant(user);
	requireFeature(user, 'conteo-fisico', 'registrar capturas de conteo');
	const scope = { tenantId, userId: user.userId, clave: movil.clave };
	const huella = huellaCaptura(input, movil.pasada);

	/** @description Recupera el recibo de la misma persona sin abrir otra pasada. */
	async function recuperar() {
		const recibo = await prisma.conteoMovilRecibo.findUnique({
			where: { tenantId_userId_clave: scope },
		});
		if (!recibo) return false;
		if (recibo.huella !== huella) {
			throw new ActionError('La clave ya se usó para otra captura.', 'IDEMPOTENCY_CONFLICT');
		}
		return true;
	}

	if (!await recuperar()) {
		try {
			await registrarCapturaConteo(input, user, movil);
		} catch (error) {
			if (!await recuperar()) throw error;
		}
	}
	return { id: movil.clave, conteoId: input.conteoId, pasada: movil.pasada };
}
