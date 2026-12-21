import { describe, expect, it } from 'vitest';
import { clienteSchema, limiteCreditoSchema } from './clientes/schemas';
import { vendorSchema } from './vendors/schemas';

describe('esquemas de clientes y proveedores con Zod 4', () => {
  it('conserva el mensaje requerido del nombre de cliente ausente', () => {
    const result = clienteSchema.safeParse({});

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues[0]?.message).toBe('El nombre es requerido');
    }
  });

  it('conserva el mensaje requerido del nombre de proveedor ausente', () => {
    const result = vendorSchema.safeParse({});

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues[0]?.message).toBe('El nombre es requerido');
    }
  });

  it('conserva el mensaje de tipo inválido del límite de crédito', () => {
    const result = limiteCreditoSchema.safeParse({
      clienteId: 'cliente-1',
      limiteCredito: 'no-numérico',
    });

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues[0]?.message).toBe(
        'El límite de crédito debe ser un número',
      );
    }
  });
});
