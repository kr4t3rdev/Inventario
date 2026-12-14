import { describe, expect, it } from 'vitest';
import { baseCashbackDevuelta, type LineaCashbackHistorica } from '../services/cashback-reversion-calculo';

const lineas: LineaCashbackHistorica[] = [
  { ventaItemId: 'a', cantidadOriginal: 3, baseElegibleCentavos: 100 },
  { ventaItemId: 'b', cantidadOriginal: 2, baseElegibleCentavos: 51 },
];
describe('base elegible histórica devuelta', () => {
  it('acumula cantidades por línea antes de redondear y conserva residuo', () => {
    expect(baseCashbackDevuelta(lineas, [{ ventaItemId: 'a', cantidad: 1 }])).toBe(33);
    expect(baseCashbackDevuelta(lineas, [{ ventaItemId: 'a', cantidad: 1 }, { ventaItemId: 'a', cantidad: 1 }])).toBe(66);
    expect(baseCashbackDevuelta(lineas, [{ ventaItemId: 'a', cantidad: 3 }, { ventaItemId: 'b', cantidad: 2 }])).toBe(151);
  });
  it('ignora mercancía no elegible; no usa importe de nota de crédito', () => {
    expect(baseCashbackDevuelta(lineas, [{ ventaItemId: 'otra', cantidad: 15 }])).toBe(0);
    expect(baseCashbackDevuelta(lineas, [{ ventaItemId: 'b', cantidad: 1 }, { ventaItemId: 'otra', cantidad: 10 }])).toBe(25);
  });
  it.each([0, -1, 1.5, 4])('rechaza cantidades imposibles %s', cantidad => {
    expect(() => baseCashbackDevuelta(lineas, [{ ventaItemId: 'a', cantidad }])).toThrow('Evidencia');
  });
  it.each([{ snapshot: [] }, { snapshot: [lineas[0], lineas[0]] }, { snapshot: [{ ...lineas[0], cantidadOriginal: 0 }] },
    { snapshot: [{ ...lineas[0], baseElegibleCentavos: 0 }] }])('rechaza snapshot incompleto %j', ({ snapshot }) => {
    expect(() => baseCashbackDevuelta(snapshot, [])).toThrow('Evidencia');
  });
});
