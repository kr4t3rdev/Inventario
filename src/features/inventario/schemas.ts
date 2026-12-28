/**
 * @description Schemas Zod para ajustes de inventario y conteos físicos.
 *
 * @module features/inventario/schemas
 */
import { z } from 'zod';

export const MOTIVOS_AJUSTE = [
	'PERDIDA',
	'DANO',
	'CADUCIDAD',
	'SOBRANTE',
	'CONSUMO_INTERNO',
	'ERROR_CONTEO',
] as const;

export type MotivoAjuste = (typeof MOTIVOS_AJUSTE)[number];

export const tipoUbicacionSchema = z.enum(['almacen', 'punto_venta']);

export const createAjusteSchema = z.object({
	productoId: z.string().min(1),
	tipoUbicacion: tipoUbicacionSchema,
	ubicacionId: z.string().min(1),
	motivo: z.enum(MOTIVOS_AJUSTE, {
		error: 'El motivo debe ser uno del catálogo',
	}),
	cantidadContada: z.coerce.number().int().min(0),
	observaciones: z.string().max(500).optional().nullable(),
});

export type CreateAjusteInput = z.infer<typeof createAjusteSchema>;

export const ajusteMovilSchema = createAjusteSchema.omit({ observaciones: true }).extend({
	cantidadContada: z.number().int().min(0).max(2_147_483_647),
	versionStock: z.string().min(1).max(200).nullable(),
}).strict();

/**
 * @description Parámetros para consultar el stock de un producto en una
 * ubicación concreta. Se usa en la pantalla de ajustes para mostrar el stock
 * actual y previsualizar la diferencia antes de aplicar el ajuste.
 */
export const stockParaAjusteSchema = z.object({
	productoId: z.string().min(1),
	tipoUbicacion: tipoUbicacionSchema,
	ubicacionId: z.string().min(1),
});

export type StockParaAjusteInput = z.infer<typeof stockParaAjusteSchema>;

export const ESTADOS_CONTEO = [
	'BORRADOR',
	'CONTEO_1',
	'CONTEO_2',
	'CONCILIADO',
	'AJUSTADO',
	'CANCELADO',
] as const;

export const iniciarConteoSchema = z.object({
	tipoUbicacion: tipoUbicacionSchema,
	ubicacionId: z.string().min(1),
	ubicacionHijaId: z.string().min(1).optional(),
	observaciones: z.string().max(500).optional().nullable(),
});
export type IniciarConteoInput = z.infer<typeof iniciarConteoSchema>;

export const registrarConteoSchema = z.object({
	conteoId: z.string().min(1),
	lineas: z
		.array(
			z.object({
				productoId: z.string().min(1),
				cantidad: z.coerce.number().int().min(0),
			}),
		),
});
export type RegistrarConteoInput = z.infer<typeof registrarConteoSchema>;

export const capturaConteoMovilSchema = z.strictObject({
	conteoId: z.string().min(1).max(200),
	pasada: z.union([z.literal(1), z.literal(2)]),
	lineas: z.array(z.strictObject({
		productoId: z.string().min(1).max(200),
		cantidad: z.number().int().min(0).max(2_147_483_647),
	})).min(1),
});
export type CapturaConteoMovilInput = z.infer<typeof capturaConteoMovilSchema>;

export const conciliarConteoSchema = z.object({
	conteoId: z.string().min(1),
	// Puede ir vacío cuando ambas capturas coinciden en todas las líneas;
	// cualquier diferencia sin valor final se rechaza con VARIANZA_SIN_RESOLVER.
	finales: z
		.array(
			z.object({
				productoId: z.string().min(1),
				contadoFinal: z.coerce.number().int().min(0),
			}),
		)
		.default([]),
});
export type ConciliarConteoInput = z.infer<typeof conciliarConteoSchema>;
