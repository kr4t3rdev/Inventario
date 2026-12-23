import { describe, expect, it } from 'vitest';
import { calcularDescuento } from '../services/cupon-validator';

const lineas = [
  { productoId: 'p1', categoriaId: 'cat-a', precioUnitario: 300, cantidad: 3 },
  { productoId: 'p2', categoriaId: 'cat-a', precioUnitario: 101, cantidad: 1 },
  { productoId: 'p3', categoriaId: 'cat-b', precioUnitario: 1, cantidad: 2 },
];
const base = { tipo: '2X1', valor: 0, totalCompra: 1003, usoMaximo: null };
const contexto = { lineas, aplicableA: 'CATEGORIA', filtros: { categoriaIds: ['cat-a'] } };

describe('promoción 2x1 contextual', () => {
  it('descuenta las unidades elegibles más baratas sin expandir el carrito', () => {
    expect(calcularDescuento({ ...base, contexto })).toBe(401);
    expect(calcularDescuento({ ...base, usoMaximo: 200, contexto })).toBe(200);
    expect(calcularDescuento({ ...base, contexto: {
      ...contexto, filtros: { ...contexto.filtros, porcentajeDescuento: 50 },
    } })).toBe(200);
  });

  it('con grupos configurados y número impar solo premia grupos completos', () => {
    expect(calcularDescuento({ ...base, contexto: {
      ...contexto, filtros: { ...contexto.filtros, unidadesElegibles: 3 },
    } })).toBe(101);
    expect(calcularDescuento({ ...base, contexto: {
      ...contexto, filtros: { categoriaIds: ['cat-b'], unidadesElegibles: 3 },
    } })).toBe(0);
    expect(calcularDescuento({ ...base, contexto: {
      lineas: [{ ...lineas[0], cantidad: 1_000_000_000 }],
    }, totalCompra: 300_000_000_000 })).toBe(150_000_000_000);
  });

  it.each([0, 1, -2, 2.5, NaN, Infinity, '2'])('no acepta grupos inválidos (%s)', (unidadesElegibles) => {
    expect(calcularDescuento({ ...base, contexto: {
      ...contexto, filtros: { ...contexto.filtros, unidadesElegibles },
    } })).toBe(0);
  });

  it.each([-1, 101, NaN, Infinity, '50'])('no acepta porcentajes inválidos (%s)', (porcentajeDescuento) => {
    expect(calcularDescuento({ ...base, contexto: {
      ...contexto, filtros: { ...contexto.filtros, porcentajeDescuento },
    } })).toBe(0);
  });
});
