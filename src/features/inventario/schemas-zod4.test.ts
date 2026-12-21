import { describe, expect, it } from 'vitest';
import { createAjusteSchema } from './schemas';

describe('validación de motivo de ajuste con Zod 4', () => {
  it.each([undefined, 'DESCONOCIDO'])('conserva el mensaje para %s', (motivo) => {
    const result = createAjusteSchema.shape.motivo.safeParse(motivo);
    expect(result.error?.issues[0].message).toBe('El motivo debe ser uno del catálogo');
  });

  it('acepta un motivo válido', () => {
    expect(createAjusteSchema.shape.motivo.safeParse('PERDIDA').success).toBe(true);
  });
});
