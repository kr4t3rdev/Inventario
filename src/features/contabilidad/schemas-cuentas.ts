/**
 * @description Zod schemas para validación de inputs de Cuentas por Cobrar y Pagar.
 *
 * @module features/contabilidad/schemas-cuentas
 */
import { z } from "zod";

// ═══ Cuentas por Cobrar ═══

export const getCuentasPorCobrarSchema = z.object({
	estado: z.enum(["PENDIENTE", "PAGADA", "PARCIAL", "ANULADA"]).optional(),
	clienteId: z.string().optional(),
	search: z.string().optional(),
	page: z.number().int().positive().default(1),
	limit: z.number().int().positive().max(1000).default(20),
});

export const createCuentaPorCobrarSchema = z.object({
	ventaId: z.string().min(1, "El ID de venta es requerido"),
	clienteId: z.string().min(1, "El ID de cliente es requerido"),
	monto: z.number().positive("El monto debe ser mayor que 0"),
	moneda: z.enum(["CUP", "USD"]).default("CUP"),
	numeroFactura: z.string().optional(),
	fechaVencimiento: z.string().datetime().optional().nullable(),
});

export const updateCuentaPorCobrarSchema = z.object({
	id: z.string().min(1),
	estado: z.enum(["PENDIENTE", "PAGADA", "PARCIAL"]).optional(),
	montoDeuda: z.number().positive().optional(),
	montoPagado: z.number().min(0).optional(),
	idTransferencia: z.string().optional(),
	fechaVencimiento: z.string().datetime().optional().nullable(),
});

export const annulCuentaPorCobrarSchema = z.object({
	id: z.string().min(1),
	motivo: z.string().trim().min(1).max(500).optional(),
});

// ═══ Estado de cuenta de cliente (F-6) ═══

export const estadoDeCuentaSchema = z.object({
	clienteId: z.string().min(1, "El ID de cliente es requerido"),
	/** Fecha ISO opcional: acota historiales; los saldos abiertos se muestran vigentes. */
	desde: z
		.string()
		.refine((v) => !Number.isNaN(new Date(v).getTime()), {
			message: "La fecha desde es inválida",
		})
		.optional(),
});

export type EstadoDeCuentaInput = z.infer<typeof estadoDeCuentaSchema>;

// ═══ Cuentas por Pagar ═══

export const getCuentasPorPagarSchema = z.object({
	estado: z.enum(["PENDIENTE", "PAGADA", "PARCIAL"]).optional(),
	tipo: z.enum(["compra", "servicio"]).optional(),
	search: z.string().optional(),
	page: z.number().int().positive().default(1),
	limit: z.number().int().positive().max(100).default(10),
});

export const createCuentaPorPagarSchema = z.object({
	numeroFactura: z.string().min(1, "El número de factura es requerido"),
	tipo: z.enum(["compra", "servicio"], {
		required_error: "El tipo es requerido",
	}),
	proveedorId: z.string().min(1, "El proveedor es requerido"),
	proveedorNombre: z.string().optional(),
	montoDeuda: z.number().positive("El monto debe ser mayor que 0"),
	moneda: z.enum(["CUP", "USD"]).default("CUP"),
	fechaEmision: z.string().datetime().optional(),
	fechaVencimiento: z.string().datetime().optional().nullable(),
	gastoCompraId: z.string().optional().nullable(),
	gastosDEId: z.string().optional().nullable(),
});

// ═══ Types inferidos ═══

export type GetCuentasPorCobrarInput = z.input<
	typeof getCuentasPorCobrarSchema
>;
export type CreateCuentaPorCobrarInput = z.infer<
	typeof createCuentaPorCobrarSchema
>;
export type UpdateCuentaPorCobrarInput = z.infer<
	typeof updateCuentaPorCobrarSchema
>;
export type AnnulCuentaPorCobrarInput = z.infer<
	typeof annulCuentaPorCobrarSchema
>;

export type GetCuentasPorPagarInput = z.input<typeof getCuentasPorPagarSchema>;
export type CreateCuentaPorPagarInput = z.input<
	typeof createCuentaPorPagarSchema
>;
