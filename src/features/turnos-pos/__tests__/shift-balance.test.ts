import { describe, expect, it } from 'vitest';
import { shiftBalance } from '../shift-balance';

describe('cuadre en centavos CUP', () => {
  it.each([0, 1, -1, 2, -2])('una diferencia de %s centavos conserva la tolerancia', diferencia => {
    const saldo = shiftBalance(500, 10000, {
      totalEfectivoCup: 10100 + diferencia, totalTarjeta: 100, totalTransferencia: 200, totalCredito: 100,
    });
    expect(saldo.diferencia).toBe(diferencia);
    expect(saldo.coincide).toBe(Math.abs(diferencia) <= 1);
  });
});
