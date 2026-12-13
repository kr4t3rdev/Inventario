import { z } from 'zod';

export const CANALES_CDP = ['POS', 'WEB', 'APP'] as const;
/** Campos editables. Cada objeto de preferencias/consentimiento enviado sustituye al anterior; null lo limpia. */
export const clienteCdpSchema = z.object({
  clienteId: z.string().min(1),
  email: z.string().email().max(254).optional().nullable(),
  emailSecondary: z.string().email().max(254).optional().nullable(),
  telefonoSecondary: z.string().max(40).optional().nullable(),
  fechaNacimiento: z.string().date().optional().nullable(),
  genero: z.string().max(20).optional().nullable(),
  preferenciasComunicacion: z.object({ email: z.boolean(), sms: z.boolean(), push: z.boolean() }).partial().strict().optional().nullable(),
  consentimientos: z.object({ marketing: z.boolean(), analytics: z.boolean(), shared: z.boolean() }).partial().strict().optional().nullable(),
  segmento: z.string().max(40).optional().nullable(),
  tags: z.array(z.string().max(40)).max(20).optional().nullable(),
  canalPreferido: z.enum(CANALES_CDP).optional().nullable(),
}).strict();
export type ClienteCdpInput = z.infer<typeof clienteCdpSchema>;
