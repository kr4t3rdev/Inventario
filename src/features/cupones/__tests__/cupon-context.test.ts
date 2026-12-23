import { describe, expect, it } from 'vitest';
import { calcularDescuento } from '../services/cupon-validator';

const lineas = [
  { productoId: 'p1', categoriaId: 'cat-a', precioUnitario: 199, cantidad: 2 },
  { productoId: 'p2', categoriaId: 'cat-b', precioUnitario: 600, cantidad: 1 },
];
const base = { tipo: 'PORCENTAJE', valor: 10, totalCompra: 998, usoMaximo: null };

describe('beneficio contextual sobre líneas del servidor', () => {
  it('solo aplica porcentaje y fijo a subtotal elegible', () => {
    const contexto = { lineas, aplicableA: 'PRODUCTO', filtros: { productoIds: ['p1'] } };
    expect(calcularDescuento({ ...base, contexto })).toBe(39);
    expect(calcularDescuento({ ...base, tipo: 'FIJO', valor: 800, contexto })).toBe(398);
    expect(calcularDescuento({ ...base, usoMaximo: 20, contexto })).toBe(20);
  });

  it('usa la categoría de la línea, no IDs de producto ni valores de filtros mal formados', () => {
    const contexto = { lineas, aplicableA: 'CATEGORIA', filtros: { categoriaIds: ['cat-b'] } };
    expect(calcularDescuento({ ...base, contexto })).toBe(60);
    expect(calcularDescuento({ ...base, contexto: { ...contexto, filtros: { categoriaIds: ['p1'] } } })).toBe(0);
    expect(calcularDescuento({ ...base, contexto: { ...contexto, filtros: { categoriaIds: 'cat-b' } } })).toBe(0);
  });

  it('no descuenta ante cantidades, precios, o total inválidos o inconsistentes', () => {
    const contexto = { lineas };
    expect(calcularDescuento({ ...base, totalCompra: 999, contexto })).toBe(0);
    expect(calcularDescuento({ ...base, contexto: { lineas: [{ ...lineas[0], cantidad: -1 }] } })).toBe(0);
    expect(calcularDescuento({ ...base, contexto: { lineas: [{ ...lineas[0], precioUnitario: NaN }] } })).toBe(0);
    expect(calcularDescuento({ ...base, contexto: { lineas: [{ ...lineas[0], cantidad: 1.5 }] } })).toBe(0);
    expect(calcularDescuento({ ...base, contexto: { ...contexto, aplicableA: 'DESCONOCIDO' } })).toBe(0);
  });
});
