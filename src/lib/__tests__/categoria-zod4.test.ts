import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/prisma', () => ({ prisma: {} }));

import { CategoriaErrorCode, CategoriaValidator } from '@/lib/categoria-validation';

describe('validación de categorías con Zod', () => {
  it('devuelve el campo y mensaje concretos al crear una categoría inválida', () => {
    const result = CategoriaValidator.validateCategoriaInput({ nombre: '' });

    expect(result.success).toBe(false);
    expect(result.errors).toEqual(expect.arrayContaining([
      expect.objectContaining({
        code: CategoriaErrorCode.INVALID_INPUT,
        field: 'nombre',
        message: 'El nombre es requerido',
      }),
    ]));
  });

  it('devuelve el campo y mensaje concretos al actualizar una categoría inválida', () => {
    const result = CategoriaValidator.validateCategoriaUpdateInput({ nombre: '' });

    expect(result).toMatchObject({
      success: false,
      errors: expect.arrayContaining([
        expect.objectContaining({
          code: CategoriaErrorCode.INVALID_INPUT,
          field: 'nombre',
          message: 'El nombre es requerido',
        }),
      ]),
    });
  });
});
