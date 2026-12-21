import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/prisma', () => ({ default: {} }));

import { reconciliacionGastoSchema } from './reconciliacion-gastos-adapter';

describe('validación del tipo de gasto con Zod 4', () => {
  it('conserva el mensaje para un tipo inválido', () => {
    const result = reconciliacionGastoSchema.safeParse({
      tipoGasto: 'desconocido',
      monto: 10,
      descripcion: 'Pago',
    });

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues).toEqual(expect.arrayContaining([
        expect.objectContaining({
          path: ['tipoGasto'],
          message: 'Tipo de gasto debe ser: salario, gastoDE o compra',
        }),
      ]));
    }
  });
});
