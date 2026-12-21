import { describe, expect, it, vi } from 'vitest';

vi.mock('@/features/compras-servicios/actions', () => ({}));

import { serviciosRecibidosSchema } from './servicios-recibidos-form';

describe('importes de servicio recibido con Zod 4', () => {
  const base = {
    servicioId: 'servicio-1',
    formaPago: 'PAGO_COMPLETO',
    estado: 'PAGADA',
  };

  it('convierte cantidad y costo ingresados como texto a números', () => {
    const result = serviciosRecibidosSchema.parse({
      ...base,
      cantidad: '3',
      costoUnitario: '25',
    });
    expect(result.cantidad).toBe(3);
    expect(result.costoUnitario).toBe(25);
  });

  it.each(['', '0', '-1', '1.5', 'inválido'])('rechaza cantidad inválida %s', (cantidad) => {
    expect(serviciosRecibidosSchema.safeParse({
      ...base,
      cantidad,
      costoUnitario: '25',
    }).success).toBe(false);
  });
});
