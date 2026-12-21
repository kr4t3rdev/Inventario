import { describe, expect, it, vi } from 'vitest';

vi.mock('@/features/empleados/actions', () => ({}));

import { empleadoSchema } from './empleados-form';
import { empleadoSchema as enhancedSchema } from './enhanced-empleados-form';

describe('mensajes requeridos de formularios de empleados con Zod 4', () => {
  it.each([
    ['nombre', empleadoSchema.shape.nombre, 'El campo Nombre no ha sido rellenado'],
    ['apellido', empleadoSchema.shape.apellido, 'El campo Apellido no ha sido rellenado'],
    ['teléfono', empleadoSchema.shape.telefono, 'El campo Teléfono no ha sido rellenado'],
    ['cargo', empleadoSchema.shape.cargo, 'El campo Cargo no ha sido rellenado'],
    ['carné', empleadoSchema.shape.ci, 'El campo Carné de identidad no ha sido rellenado'],
    ['nombre mejorado', enhancedSchema.shape.nombre, 'El campo Nombre no ha sido rellenado'],
    ['apellido mejorado', enhancedSchema.shape.apellido, 'El campo Apellido no ha sido rellenado'],
    ['teléfono mejorado', enhancedSchema.shape.telefono, 'El campo Teléfono no ha sido rellenado'],
    ['cargo mejorado', enhancedSchema.shape.cargo, 'El campo Cargo no ha sido rellenado'],
    ['moneda', enhancedSchema.shape.monedaSalario, 'El campo Moneda del salario no ha sido seleccionada'],
  ])('%s conserva su mensaje', (_campo, schema, message) => {
    expect(schema.safeParse(undefined).error?.issues[0].message).toBe(message);
  });

  it('conserva la validación de longitud del carné', () => {
    expect(empleadoSchema.shape.ci.safeParse('123').error?.issues[0].message)
      .toBe('El carné debe tener 11 dígitos');
    expect(empleadoSchema.shape.ci.safeParse('12345678901').success).toBe(true);
  });
});
