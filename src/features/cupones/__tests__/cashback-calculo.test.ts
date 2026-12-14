import { describe, expect, it } from 'vitest';
import { calcularCashback, type CashbackInput } from '../services/cashback-calculo';

const base: CashbackInput = {
  lineas: [{ cantidad: 1, precioUnitario: 10000, elegible: true }],
  descuentoVenta: 0, porcentaje: 10, usoMaximo: null,
  monedaVenta: 'CUP', monedaCanje: 'CUP', puntosMinimos: 100, valorCanjeCentavos: 100,
};

describe('cashback histórico en puntos, nunca descuento monetario', () => {
  it('convierte el porcentaje en centavos y después en bloques de puntos', () => {
    expect(calcularCashback(base)).toEqual({
      moneda: 'CUP', porcentajeBps: 1000, baseElegibleCentavos: 10000,
      recompensaCentavos: 1000, puntos: 1000, puntosMinimos: 100, valorCanjeCentavos: 100,
      lineas: [{ indice: 0, cantidad: 1, baseElegibleCentavos: 10000 }],
    });
  });
  it('prorratea descuento entre todas las líneas, pero recompensa solo neto elegible', () => {
    const lineas = [
      { cantidad: 1, precioUnitario: 101, elegible: true },
      { cantidad: 1, precioUnitario: 100, elegible: false },
      { cantidad: 1, precioUnitario: 99, elegible: true },
    ];
    const input = { ...base, lineas, descuentoVenta: 1, porcentaje: 10.25, valorCanjeCentavos: 50 };
    expect(calcularCashback(input)).toMatchObject({
      porcentajeBps: 1025, baseElegibleCentavos: 199, recompensaCentavos: 20, puntos: 40,
      lineas: [{ indice: 0, cantidad: 1, baseElegibleCentavos: 101 },
        { indice: 2, cantidad: 1, baseElegibleCentavos: 98 }],
    });
    expect(calcularCashback({ ...input, usoMaximo: 15 })).toMatchObject({ recompensaCentavos: 15, puntos: 30 });
  });
  it('redondea cada conversión por defecto sin flotar ni superar el entero persistible', () => {
    expect(calcularCashback({ ...base, lineas: [{ cantidad: 3, precioUnitario: 101, elegible: true }],
      porcentaje: 1.01, puntosMinimos: 100, valorCanjeCentavos: 7 })).toMatchObject({
      recompensaCentavos: 3, puntos: 42,
    });
    expect(calcularCashback({ ...base, lineas: [{ cantidad: 1, precioUnitario: 2147483647, elegible: true }],
      porcentaje: 100, puntosMinimos: 1, valorCanjeCentavos: 1 })).toMatchObject({
      recompensaCentavos: 2147483647, puntos: 2147483647,
    });
  });
  it.each([
    { porcentaje: 0 }, { porcentaje: 100.01 }, { porcentaje: 1.001 }, { porcentaje: NaN },
    { descuentoVenta: -1 }, { descuentoVenta: 10001 }, { usoMaximo: 0 }, { usoMaximo: 0.1 },
    { monedaCanje: null }, { monedaCanje: 'USD' }, { monedaVenta: '' },
    { puntosMinimos: 0 }, { valorCanjeCentavos: 0 }, { puntosMinimos: 0.5 },
    { lineas: [] }, { lineas: [{ cantidad: 1, precioUnitario: 50, elegible: false }] },
    { lineas: [{ cantidad: 1.5, precioUnitario: 50, elegible: true }] },
    { lineas: [{ cantidad: 1, precioUnitario: 1, elegible: true }] },
    { lineas: [{ cantidad: 2, precioUnitario: 2147483647, elegible: true }] },
    { puntosMinimos: 2147483647, valorCanjeCentavos: 1 },
    { descuentoVenta: 10000 },
  ] satisfies Partial<CashbackInput>[])('rechaza beneficio inválido o sin recompensa: %j', cambios => {
    expect(calcularCashback({ ...base, ...cambios })).toBeNull();
  });
});
