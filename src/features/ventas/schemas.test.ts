import { describe, expect, it } from 'vitest';
import { createVentaSchema } from './schemas';

describe('createVentaSchema', () => {
  it('preserves a non-negative transport charge for invoiced sales', () => {
    const result = createVentaSchema.parse({
      puntoDeVentaId: 'pv-1',
      items: [{ productoId: 'product-1', cantidad: 1, precioUnitario: 100 }],
      cargoTransporte: 25,
    });

    expect(result.cargoTransporte).toBe(25);
  });

  it('rejects a negative transport charge', () => {
    expect(() =>
      createVentaSchema.parse({
        puntoDeVentaId: 'pv-1',
        items: [{ productoId: 'product-1', cantidad: 1, precioUnitario: 100 }],
        cargoTransporte: -1,
      }),
    ).toThrow();
  });
});

describe('confirmación de puntos estimados cashback', () => {
  const input = { puntoDeVentaId: 'pv-1', items: [{ productoId: 'p1', cantidad: 1, precioUnitario: 100 }] };
  it('conserva puntos esperados asociados a código explícito', () => {
    expect(createVentaSchema.parse({ ...input, cuponCodigo: 'CASH', cashbackPuntosEsperados: 100 })).toMatchObject({
      cuponCodigo: 'CASH', cashbackPuntosEsperados: 100,
    });
  });
  it.each([{ cashbackPuntosEsperados: 1 }, { cuponCodigo: ' ', cashbackPuntosEsperados: 1 },
    { cuponCodigo: 'CASH', cashbackPuntosEsperados: 0 }, { cuponCodigo: 'CASH', cashbackPuntosEsperados: -1 },
    { cuponCodigo: 'CASH', cashbackPuntosEsperados: 1.5 }, { cuponCodigo: 'CASH', cashbackPuntosEsperados: 2147483648 },
    { cuponCodigo: 'CASH', cashbackPuntosEsperados: 1, modoPedido: true }])('rechaza confirmación inválida %j', cambio => {
    expect(createVentaSchema.safeParse({ ...input, ...cambio }).success).toBe(false);
  });
});
