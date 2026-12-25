import type { Prisma } from '@/generated/prisma/client';
import { saldoDisponibleLote } from '../lib/saldo-lote';

/**
 * @description Proyección del lote y de su documento de origen para la trazabilidad.
 * Las relaciones se resuelven por FK compuesta con `tenantId`, por lo que solo
 * incluyen documentos del mismo tenant que el lote consultado.
 */
export const trazabilidadLoteSelect = {
	id: true,
	codigo: true,
	productoId: true,
	fechaVencimiento: true,
	cantidadInicial: true,
	cantidadDisponible: true,
	producto: { select: { nombre: true } },
	compraItem: {
		select: {
			cantidad: true,
			compraDocumento: {
				select: {
					compraDocumentoId: true,
					numeroFactura: true,
					fechaCompra: true,
					estado: true,
					proveedor: { select: { nombre: true } },
				},
			},
		},
	},
	recepcionItem: {
		select: {
			cantidad: true,
			recepcion: {
				select: {
					id: true,
					fecha: true,
					orden: {
						select: {
							id: true,
							estado: true,
							proveedor: { select: { nombre: true } },
						},
					},
				},
			},
		},
	},
	allocations: {
		orderBy: { createdAt: 'asc' },
		select: {
			id: true,
			cantidad: true,
			costoUnitarioSnapshot: true,
			ventaItem: {
				select: {
					id: true,
					cantidad: true,
					venta: {
						select: {
							ventaId: true,
							createdAt: true,
							estado: true,
							cliente: { select: { nombre: true } },
							factura: { select: { numeroFactura: true } },
						},
					},
				},
			},
		},
	},
} satisfies Prisma.LoteSelect;

/**
 * @description Registro del lote con su documento de origen, tal como lo devuelve Prisma.
 */
export type RegistroLoteTrazabilidad = Prisma.LoteGetPayload<{
	select: typeof trazabilidadLoteSelect;
}>;

/**
 * @description Documento que originó el lote: factura de compra o recepción de una orden de compra.
 */
export type OrigenTrazabilidadLote = {
	tipo: 'COMPRA' | 'RECEPCION';
	documentoId: string;
	numero: string;
	fecha: Date;
	estado: string;
	proveedor: string;
	cantidad: number;
};

/**
 * @description Venta que consumió unidades del lote mediante una asignación FIFO/FEFO.
 */
export type DestinoTrazabilidadLote = {
	ventaId: string;
	ventaItemId: string;
	fecha: Date;
	estado: string;
	cliente: string;
	numeroFactura: string | null;
	cantidad: number;
	costoUnitario: number | null;
};

/**
 * @description Trazabilidad completa del lote: datos, documento de origen y ventas destino.
 */
export type TrazabilidadLote = {
	lote: {
		id: string;
		codigo: string;
		productoId: string;
		productoNombre: string;
		fechaVencimiento: Date | null;
		cantidadInicial: number;
		cantidadDisponible: number;
	};
	origen: OrigenTrazabilidadLote | null;
	destinos: DestinoTrazabilidadLote[];
	cantidadAsignada: number;
};

/**
 * @description Construye el documento de origen del lote con precedencia de compra sobre recepción.
 * @param {RegistroLoteTrazabilidad} registro - Lote con sus relaciones de origen cargadas.
 * @returns {OrigenTrazabilidadLote | null} Documento de origen o null si el lote no tiene origen.
 */
export function construirOrigenTrazabilidad(
	registro: RegistroLoteTrazabilidad,
): OrigenTrazabilidadLote | null {
	if (registro.compraItem) {
		const documento = registro.compraItem.compraDocumento;
		return {
			tipo: 'COMPRA',
			documentoId: documento.compraDocumentoId,
			numero: documento.numeroFactura || 'Compra sin factura',
			fecha: documento.fechaCompra,
			estado: documento.estado,
			proveedor: documento.proveedor.nombre,
			cantidad: registro.compraItem.cantidad,
		};
	}
	if (registro.recepcionItem) {
		const recepcion = registro.recepcionItem.recepcion;
		return {
			tipo: 'RECEPCION',
			documentoId: recepcion.id,
			numero: recepcion.orden.id,
			fecha: recepcion.fecha,
			estado: recepcion.orden.estado,
			proveedor: recepcion.orden.proveedor.nombre,
			cantidad: registro.recepcionItem.cantidad,
		};
	}
	return null;
}

/**
 * @description Construye la trazabilidad completa del lote: datos, origen y ventas destino.
 * @param {RegistroLoteTrazabilidad} registro - Lote con origen y asignaciones cargadas.
 * @returns {TrazabilidadLote} DTO de trazabilidad listo para la interfaz.
 */
export function construirTrazabilidadLote(registro: RegistroLoteTrazabilidad): TrazabilidadLote {
	const destinos = registro.allocations.map((allocation) => ({
		ventaId: allocation.ventaItem.venta.ventaId,
		ventaItemId: allocation.ventaItem.id,
		fecha: allocation.ventaItem.venta.createdAt,
		estado: allocation.ventaItem.venta.estado,
		cliente: allocation.ventaItem.venta.cliente?.nombre ?? 'Cliente general',
		numeroFactura: allocation.ventaItem.venta.factura?.numeroFactura ?? null,
		cantidad: allocation.cantidad,
		costoUnitario: allocation.costoUnitarioSnapshot == null ? null : Number(allocation.costoUnitarioSnapshot),
	}));

	const cantidadAsignada = destinos.reduce((total, destino) => total + destino.cantidad, 0);
	return {
		lote: {
			id: registro.id,
			codigo: registro.codigo,
			productoId: registro.productoId,
			productoNombre: registro.producto.nombre,
			fechaVencimiento: registro.fechaVencimiento,
			cantidadInicial: registro.cantidadInicial,
			cantidadDisponible: saldoDisponibleLote(registro.cantidadDisponible, cantidadAsignada),
		},
		origen: construirOrigenTrazabilidad(registro),
		destinos,
		cantidadAsignada,
	};
}
