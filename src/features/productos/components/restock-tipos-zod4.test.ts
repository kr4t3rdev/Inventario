import { describe, expect, it, vi } from 'vitest';

vi.mock('@/features/productos/actions', () => ({}));

import { restockSchema } from './restock-form';

describe('precios de reposición con Zod 4', () => {
  const base = {
    cantidad: '2',
    moneda: 'CUP',
    formaPago: 'PAGO_PARCIAL',
    estado: 'PENDIENTE',
  };

  it('conserva precios vacíos y convierte la cantidad', () => {
    const result = restockSchema.parse({ ...base, precioCosto: '', precioVenta: '' });
    expect(result).toMatchObject({ cantidad: 2, precioCosto: '', precioVenta: '' });
  });

  it('convierte precios y acepta un margen suficiente', () => {
    const result = restockSchema.parse({ ...base, precioCosto: '100', precioVenta: '120' });
    expect(result).toMatchObject({ precioCosto: 100, precioVenta: 120 });
  });

  it('rechaza un margen menor al requerido', () => {
    const result = restockSchema.safeParse({ ...base, precioCosto: '100', precioVenta: '105' });
    expect(result.success).toBe(false);
    expect(result.error?.issues.some((issue) => issue.path[0] === 'precioVenta')).toBe(true);
  });
});
