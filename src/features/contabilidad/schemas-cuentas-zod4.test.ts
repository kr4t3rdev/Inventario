import { describe, expect, it } from 'vitest';
import { createCuentaPorPagarSchema } from './schemas-cuentas';

describe('validación de cuenta por pagar con Zod 4', () => {
  it('conserva el mensaje cuando falta el tipo', () => {
    const result = createCuentaPorPagarSchema.safeParse({
      numeroFactura: 'FAC-001',
      proveedorId: 'prov-1',
      montoDeuda: 100,
    });

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues).toEqual(expect.arrayContaining([
        expect.objectContaining({
          path: ['tipo'],
          message: 'El tipo es requerido',
        }),
      ]));
    }
  });

  it('conserva el mensaje cuando el tipo no es válido', () => {
    const result = createCuentaPorPagarSchema.safeParse({
      numeroFactura: 'FAC-001',
      tipo: 'otro',
      proveedorId: 'prov-1',
      montoDeuda: 100,
    });

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues).toEqual(expect.arrayContaining([
        expect.objectContaining({
          path: ['tipo'],
          message: 'El tipo es requerido',
        }),
      ]));
    }
  });
});
