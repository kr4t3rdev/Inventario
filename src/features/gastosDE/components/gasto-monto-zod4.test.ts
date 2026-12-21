import { describe, expect, it, vi } from 'vitest';

vi.mock('@/features/gastosDE/actions', () => ({}));
vi.mock('@/features/gastosDE/adjuntos', () => ({}));
vi.mock('@/features/empleados/actions', () => ({}));

import { gastosDESchema } from './GastoDEForm';

describe('validación del monto de gastos con Zod 4', () => {
  it.each(['abc', undefined, NaN])('muestra el mensaje propio para %s', (value) => {
    expect(gastosDESchema.shape.monto.safeParse(value).error?.issues[0].message)
      .toBe('Ingrese un monto válido');
  });

  it.each(['', 0, -1])('mantiene el mensaje de monto positivo para %s', (value) => {
    expect(gastosDESchema.shape.monto.safeParse(value).error?.issues[0].message)
      .toBe('El monto debe ser mayor a 0');
  });

  it('convierte una cadena numérica positiva', () => {
    expect(gastosDESchema.shape.monto.parse('12.50')).toBe(12.5);
  });
});
