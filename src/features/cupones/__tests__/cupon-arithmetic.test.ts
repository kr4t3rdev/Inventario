import { describe, expect, it } from 'vitest';
import { calcularDescuento } from '../services/cupon-validator';

const calcular = (tipo: string, valor: number, totalCompra: number, usoMaximo: number | null = null) =>
  calcularDescuento({ tipo, valor, totalCompra, usoMaximo });

describe('aritmética de cupones monetarios en centavos', () => {
  it('redondea hacia abajo y aplica el menor de subtotal y límite', () => {
    expect(calcular('PORCENTAJE', 12.5, 999)).toBe(124);
    expect(calcular('PORCENTAJE', 20, 999, 100)).toBe(100);
    expect(calcular('PORCENTAJE', 125, 999)).toBe(999);
    expect(calcular('FIJO', 300, 200)).toBe(200);
    expect(calcular('FIJO', 200.9, 500, 100.9)).toBe(100);
    expect(calcular('FIJO', 200, 500, 0)).toBe(0);
  });

  it.each([NaN, Infinity, -Infinity, -1])('rechaza importes o porcentajes inválidos (%s)', (bad) => {
    for (const tipo of ['PORCENTAJE', 'FIJO']) {
      expect(calcular(tipo, bad, 500)).toBe(0);
      expect(calcular(tipo, 10, bad)).toBe(0);
      expect(calcular(tipo, 10, 500, bad)).toBe(0);
    }
  });

  it('no produce descuentos fraccionarios ni activa tipos pendientes', () => {
    expect(calcular('FIJO', 200, 100.9)).toBe(100);
    expect(calcular('CASHBACK_PUNTOS', 10, 500)).toBe(0);
    expect(calcular('2X1', 100, 500)).toBe(0);
    expect(calcular('PRODUCTO_GRATIS', 100, 500)).toBe(0);
  });
});
