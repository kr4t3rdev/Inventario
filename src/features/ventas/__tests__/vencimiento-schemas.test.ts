import { describe, expect, it } from 'vitest';
import { createVentaSchema, facturarVentaSchema } from '../schemas';

const venta = {
  puntoDeVentaId: 'pv-1',
  items: [{ productoId: 'producto-1', cantidad: 1, precioUnitario: 100 }],
};

describe('contrato de vencimiento compartido', () => {
  it.each(['2030-01-01', '2032-02-29', '2032-02-29T03:00:00.000Z', '2030-01-01T00:00:00-05:00'])(
    'admite la fecha válida %s, incluso sin tipo explícito',
    fechaVencimiento => {
      expect(createVentaSchema.safeParse({ ...venta, fechaVencimiento }).success).toBe(true);
      expect(facturarVentaSchema.safeParse({ tipoVencimiento: 'fecha', fechaVencimiento }).success).toBe(true);
    },
  );

  it.each(['2030-02-29', '2032-02-30T03:00:00.000Z', '2030-01-01T00:00:00+99:99'])(
    'no acepta fechas que se desbordan en el calendario ni offsets inválidos (%s)',
    fechaVencimiento => {
      expect(createVentaSchema.safeParse({ ...venta, fechaVencimiento }).success).toBe(false);
      expect(facturarVentaSchema.safeParse({ fechaVencimiento }).success).toBe(false);
    },
  );

  it('permite un plazo calculado por el servidor o un contado sin vencimiento', () => {
    for (const tipoVencimiento of ['plazo', 'contra_pago']) {
      expect(createVentaSchema.safeParse({ ...venta, tipoVencimiento }).success).toBe(true);
      expect(facturarVentaSchema.safeParse({ tipoVencimiento }).success).toBe(true);
    }
  });

  it('exige fecha al facturar una venta entregada con vencimiento específico', () => {
    expect(facturarVentaSchema.safeParse({ tipoVencimiento: 'fecha' }).success).toBe(false);
  });
});
