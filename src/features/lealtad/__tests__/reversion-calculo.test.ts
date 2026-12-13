import { describe, expect, it } from 'vitest';
import { calcularDeltaReversion } from '../services/reversion-calculo';

const base = { puntosOriginales: 7, netoOriginal: 1000, netoDevueltoAcumulado: 333, puntosYaRevertidos: 0 };
describe('D2: reversión proporcional acumulada', () => {
  it('acumula el objetivo, no redondea cada devolución aisladamente', () => {
    expect(calcularDeltaReversion(base)).toBe(2);
    expect(calcularDeltaReversion({ ...base, netoDevueltoAcumulado: 666, puntosYaRevertidos: 2 })).toBe(2);
    expect(calcularDeltaReversion({ ...base, netoDevueltoAcumulado: 1000, puntosYaRevertidos: 4 })).toBe(3);
  });
  it('repetición no vuelve a descontar los puntos', () => {
    expect(calcularDeltaReversion({ ...base, puntosYaRevertidos: 2 })).toBe(0);
    expect(calcularDeltaReversion({ ...base, netoDevueltoAcumulado: 1000, puntosYaRevertidos: 7 })).toBe(0);
  });
  it('anulación o devolución total revierte exactamente los puntos históricos', () => {
    expect(calcularDeltaReversion({ ...base, netoDevueltoAcumulado: 1000 })).toBe(7);
    // La recompensa no puede rebasar el crédito original ni siquiera ante excedente histórico.
    expect(calcularDeltaReversion({ ...base, netoDevueltoAcumulado: 1001 })).toBe(7);
  });
  it('cero puntos históricos y cero neto no producen un ajuste inventado', () => {
    expect(calcularDeltaReversion({ puntosOriginales: 0, netoOriginal: 0, netoDevueltoAcumulado: 0, puntosYaRevertidos: 0 })).toBe(0);
    expect(calcularDeltaReversion({ ...base, netoDevueltoAcumulado: 0 })).toBe(0);
  });
  it('mantiene precisión de enteros aun cuando el producto excede MAX_SAFE_INTEGER', () => {
    expect(calcularDeltaReversion({ puntosOriginales: 2147483647, netoOriginal: 2147483647, netoDevueltoAcumulado: 2147483646, puntosYaRevertidos: 0 })).toBe(2147483646);
    expect(calcularDeltaReversion({ puntosOriginales: 2147483646, netoOriginal: 2147483647, netoDevueltoAcumulado: 2147483646, puntosYaRevertidos: 0 })).toBe(2147483645);
  });
  it.each([
    { puntosOriginales: -1 }, { netoOriginal: 0 }, { netoDevueltoAcumulado: -1 },
    { puntosYaRevertidos: 8 }, { puntosYaRevertidos: 3 }, { puntosOriginales: 1.5 },
    { netoDevueltoAcumulado: NaN }, { netoOriginal: Infinity },
  ])('rechaza evidencia inconsistente %j', (cambio) => {
    expect(() => calcularDeltaReversion({ ...base, ...cambio })).toThrow('Evidencia de reversión inválida');
  });
});
