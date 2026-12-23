import { describe, expect, it } from 'vitest';
import { calcularDescuento } from '../services/cupon-validator';

const lineas = [
  { productoId: 'p1', categoriaId: 'cat-a', precioUnitario: 300, cantidad: 2 },
  { productoId: 'p2', categoriaId: 'cat-b', precioUnitario: 100, cantidad: 2 },
];
const base = { tipo: 'PRODUCTO_GRATIS', valor: 0, totalCompra: 800, usoMaximo: null };

describe('producto gratis', () => {
  it('selecciona los productos autorizados, con cantidades y límite', () => {
    const contexto = { lineas, filtros: { productoIds: ['p1'], unidadesGratis: 2 } };
    expect(calcularDescuento({ ...base, contexto })).toBe(600);
    expect(calcularDescuento({ ...base, contexto, usoMaximo: 400 })).toBe(400);
    expect(calcularDescuento({ ...base, contexto: { ...contexto, aplicableA: 'CATEGORIA',
      filtros: { ...contexto.filtros, categoriaIds: ['cat-b'] } } })).toBe(0);
    expect(calcularDescuento({ ...base, contexto: { lineas } })).toBe(100);
  });

  it.each([0, -1, 1.5, Infinity, NaN, '1'])('rechaza unidades inválidas (%s)', (unidadesGratis) => {
    expect(calcularDescuento({ ...base, contexto: { lineas, filtros: { unidadesGratis } } })).toBe(0);
  });
});

describe('envío gratis', () => {
  const envio = { ...base, tipo: 'ENVIO_GRATIS', valor: 250, totalCompra: 950 };

  it('solo descuenta el envío real y respeta el límite', () => {
    const contexto = { lineas, costoEnvio: 150 };
    expect(calcularDescuento({ ...envio, contexto })).toBe(150);
    expect(calcularDescuento({ ...envio, contexto, usoMaximo: 70 })).toBe(70);
    expect(calcularDescuento({ ...envio, contexto, valor: 50 })).toBe(50);
  });

  it('no descuenta sin costo confirmado, con totales inconsistentes o contexto inválido', () => {
    expect(calcularDescuento(envio)).toBe(0);
    expect(calcularDescuento({ ...envio, contexto: { lineas } })).toBe(0);
    expect(calcularDescuento({ ...envio, contexto: { lineas, costoEnvio: -100 } })).toBe(0);
    expect(calcularDescuento({ ...envio, contexto: { lineas, costoEnvio: 100 } })).toBe(0);
    expect(calcularDescuento({ ...envio, contexto: { lineas, costoEnvio: 150,
      aplicableA: 'PRODUCTO', filtros: { productoIds: ['no-existe'] } } })).toBe(0);
  });

  it('no añade envío al subtotal elegible de cupones monetarios', () => {
    expect(calcularDescuento({ ...envio, tipo: 'PORCENTAJE', valor: 10,
      contexto: { lineas, costoEnvio: 150 } })).toBe(80);
    expect(calcularDescuento({ ...envio, tipo: 'CASHBACK_PUNTOS',
      contexto: { lineas, costoEnvio: 150 } })).toBe(0);
  });
});
