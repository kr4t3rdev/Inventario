import { z } from 'zod';
export const reporteSchema = z.object({ periodo: z.string(), tipo: z.string() });
export const reporteTemporalDocumentalSchema = z.object({
  tipo: z.literal('temporal-documental'),
  start: z.string(),
  endExclusive: z.string(),
}).strict();
export type ReporteInput = z.infer<typeof reporteSchema> | z.infer<typeof reporteTemporalDocumentalSchema>;
