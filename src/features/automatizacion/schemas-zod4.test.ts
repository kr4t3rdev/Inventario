import { describe, expect, it } from 'vitest';
import { triggerAutomatizacionSchema } from './schemas';

describe('esquema de automatización con Zod 4', () => {
  const input = {
    nombre: 'Aviso',
    evento: 'COMPRA_COMPLETADA',
    accion: 'EMAIL',
    canal: 'correo',
  };

  it('conserva objetos anidados en condiciones y payload', () => {
    const conditions = { monto: { minimo: 100 }, activo: true };
    const payload = { plantilla: 'compra', variables: ['nombre'] };

    expect(triggerAutomatizacionSchema.parse({
      ...input, condiciones: conditions, payload,
    })).toMatchObject({ condiciones: conditions, payload });
  });

  it('aplica los valores por defecto a los mapas', () => {
    expect(triggerAutomatizacionSchema.parse(input)).toMatchObject({
      condiciones: {},
      payload: {},
    });
  });

  it('rechaza valores que no son mapas', () => {
    expect(triggerAutomatizacionSchema.safeParse({
      ...input, condiciones: 'incorrecto', payload: [],
    }).success).toBe(false);
  });
});
