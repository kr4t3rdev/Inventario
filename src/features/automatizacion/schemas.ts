/**
 * @description Schemas Zod para automatización (triggers y webhooks).
 *
 * @module features/automatizacion/schemas
 */
import { z } from 'zod';

const triggerFields = z.object({
  nombre: z.string().min(1),
  evento: z.enum(['COMPRA_COMPLETADA', 'CUMPLEANOS', 'TIER_ALCANZADO', 'CHURN_RISK', 'CARRITO_ABANDONADO', 'MISION_COMPLETADA']),
  condiciones: z.record(z.string(), z.unknown()),
  accion: z.enum(['EMAIL', 'SMS', 'PUSH', 'CUPON', 'PUNTOS_BONUS']),
  payload: z.record(z.string(), z.unknown()),
  canal: z.string().min(1),
  delayMinutos: z.number().int().min(0).max(2147483647),
  activo: z.boolean(),
  vecesMaximo: z.number().int().positive().max(2147483647).nullable().optional(),
});

export const triggerAutomatizacionSchema = triggerFields.extend({
  condiciones: triggerFields.shape.condiciones.default({}),
  payload: triggerFields.shape.payload.default({}),
  delayMinutos: triggerFields.shape.delayMinutos.default(0),
  activo: triggerFields.shape.activo.default(true),
});

// Zod 4 aplica defaults incluso en propiedades opcionales; un PATCH nunca los debe incorporar.
export const triggerAutomatizacionUpdateSchema = triggerFields.partial().extend({ triggerId: z.string().min(1) });

const webhookFields = z.object({
  url: z.string().url(),
  eventos: z.array(z.string()).min(1),
  secreto: z.string().min(8),
  activo: z.boolean(),
});

export const webhookLealtadSchema = webhookFields.extend({ activo: webhookFields.shape.activo.default(true) });
export const webhookLealtadUpdateSchema = webhookFields.partial().extend({ webhookId: z.string() });

export type TriggerAutomatizacionInput = z.infer<typeof triggerAutomatizacionSchema>;
export type TriggerAutomatizacionUpdateInput = z.infer<typeof triggerAutomatizacionUpdateSchema>;
export type WebhookLealtadInput = z.infer<typeof webhookLealtadSchema>;
export type WebhookLealtadUpdateInput = z.infer<typeof webhookLealtadUpdateSchema>;
