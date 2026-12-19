import { describe, expect, it, vi } from 'vitest';
import { readBankCashMovements } from './bank-cash-movements';

const from = new Date('2026-11-01T04:00:00Z');
const until = new Date('2026-12-01T05:00:00Z');
const scope = { tenantId: 'tenant', accountId: 'bank', currency: 'USD', from, until };
const row = { fechaReconciliacion: from, moneda: 'USD', monto: '10',
  monedaCuenta: null, montoCuenta: null };

describe('bank cash movements', () => {
  it('counts each cash reconciliation once and uses the amount debited in account currency', async () => {
    const findMany = vi.fn().mockResolvedValue([
      { ...row, reconciliacionId: '1', tipoReconciliacion: 'PRESTAMO_CASH_DESEMBOLSO' },
      { ...row, reconciliacionId: '2', tipoReconciliacion: 'PRESTAMO_CASH' },
      { ...row, reconciliacionId: '3', tipoReconciliacion: 'DEUDA_CASH_DESEMBOLSO' },
      { ...row, reconciliacionId: '4', tipoReconciliacion: 'DEUDA_CASH',
        moneda: 'CUP', monto: '3000', montoCuenta: '10', monedaCuenta: 'USD' },
    ]);
    const result = await readBankCashMovements({ reconciliacionVenta: { findMany } } as never, scope);
    expect(result.map(({ id, delta }) => [id, delta])).toEqual([
      ['reconciliacion-venta:1', '-10'], ['reconciliacion-venta:2', '10'],
      ['reconciliacion-venta:3', '10'], ['reconciliacion-venta:4', '-10'],
    ]);
    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        tenantId: 'tenant', cuentaId: 'bank', cuentaBancaria: { tenantId: 'tenant' },
        fechaReconciliacion: { gte: from, lt: until },
        tipoReconciliacion: { in: [
          'PRESTAMO_CASH_DESEMBOLSO', 'PRESTAMO_CASH', 'DEUDA_CASH_DESEMBOLSO', 'DEUDA_CASH',
        ] },
      }),
    }));
  });

  it('rejects a foreign payment without its persisted bank amount', async () => {
    const findMany = vi.fn().mockResolvedValue([
      { ...row, moneda: 'CUP', reconciliacionId: '1', tipoReconciliacion: 'DEUDA_CASH' },
    ]);
    await expect(readBankCashMovements({ reconciliacionVenta: { findMany } } as never, scope))
      .rejects.toThrow('Movimiento de préstamo o deuda no verificable');
  });
});
