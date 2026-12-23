import { describe, expect, it } from 'vitest';
import { cashbackSnapshotValido, coincideCashback, type CashbackReserva } from '../services/cashback-reserva';

const base: CashbackReserva = {
  programaId: 'p1', moneda: 'CUP', porcentajeBps: 1000, baseElegibleCentavos: 1000,
  recompensaCentavos: 100, puntos: 100, puntosMinimos: 100, valorCanjeCentavos: 100,
  lineas: [{ ventaItemId: 'i1', cantidadOriginal: 2, baseElegibleCentavos: 600 },
    { ventaItemId: 'i2', cantidadOriginal: 1, baseElegibleCentavos: 400 }],
};
const items = [{ id: 'i1', cantidad: 2, total: 800 }, { id: 'i2', cantidad: 1, total: 400 }];

describe('snapshot de cashback para reservar', () => {
  it('acepta recompensa positiva incluso limitada por tope', () => {
    expect(cashbackSnapshotValido(base, items)).toBe(true);
    expect(cashbackSnapshotValido({ ...base, recompensaCentavos: 50, puntos: 50 }, items)).toBe(true);
  });
  it.each([
    { programaId: '' }, { moneda: 'cup' }, { porcentajeBps: 10001 }, { puntos: 0 },
    { puntos: 101 }, { recompensaCentavos: 101, puntos: 101 }, { baseElegibleCentavos: 999 },
    { valorCanjeCentavos: 0 }, { lineas: [] }, { lineas: [base.lineas[0], base.lineas[0]] },
    { lineas: [{ ...base.lineas[0], ventaItemId: 'otra' }, base.lineas[1]] },
    { lineas: [{ ...base.lineas[0], cantidadOriginal: 1 }, base.lineas[1]] },
    { lineas: [{ ...base.lineas[0], baseElegibleCentavos: 900 }, { ...base.lineas[1], baseElegibleCentavos: 100 }] },
  ])('rechaza evidencia incoherente %j', (cambio) => {
    expect(cashbackSnapshotValido({ ...base, ...cambio }, items)).toBe(false);
  });
  it('compara todas las unidades y líneas sin depender del orden de lectura', () => {
    expect(coincideCashback(base, { ...base, lineas: [...base.lineas].reverse() })).toBe(true);
    expect(coincideCashback(base, { ...base, programaId: 'otro' })).toBe(false);
    expect(coincideCashback(base, { ...base, lineas: [{ ...base.lineas[0], baseElegibleCentavos: 599 }, base.lineas[1]] })).toBe(false);
    expect(coincideCashback(base, null)).toBe(false);
    expect(coincideCashback(null, null)).toBe(true);
  });
});
