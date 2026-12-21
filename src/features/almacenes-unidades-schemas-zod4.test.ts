import { describe, expect, it } from 'vitest';
import { almacenSchema } from './almacenes/schemas';
import { unidadSchema } from './unidades/schemas';

describe('esquemas de almacenes y unidades con Zod 4', () => {
  it('conserva el mensaje requerido del nombre de almacén', () => {
    const result = almacenSchema.safeParse({});

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues[0]?.message).toBe('El nombre es requerido');
    }
  });

  it('conserva los mensajes requeridos de nombre y símbolo de unidad', () => {
    const result = unidadSchema.safeParse({});

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues.map((issue) => issue.message)).toEqual(
        expect.arrayContaining(['El nombre es requerido', 'El símbolo es requerido']),
      );
    }
  });
});
