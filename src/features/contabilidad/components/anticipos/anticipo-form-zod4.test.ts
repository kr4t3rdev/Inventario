import { describe, expect, it, vi } from 'vitest';

vi.mock('@/features/contabilidad/actions-anticipos', () => ({}));

import { anticipoSchema, buildCreateAnticipoPayload } from './anticipo-form';

describe('importe de anticipo con Zod 4', () => {
  it('convierte el importe ingresado antes de construir el payload', () => {
    const data = anticipoSchema.parse({
      tipo: 'PAGO',
      contratoId: 'contrato-1',
      moneda: 'CUP',
      monto: '123.45',
    });

    expect(buildCreateAnticipoPayload(data, 'proveedor-1')).toMatchObject({
      tipo: 'PAGO',
      proveedorId: 'proveedor-1',
      monto: 123.45,
    });
  });

  it.each(['', '0', '-1', 'inválido'])('rechaza el importe %s', (monto) => {
    expect(anticipoSchema.shape.monto.safeParse(monto).success).toBe(false);
  });
});
