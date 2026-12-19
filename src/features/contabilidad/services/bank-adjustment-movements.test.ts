import { describe, expect, it, vi } from 'vitest';
import { readBankAdjustmentMovements } from './bank-adjustment-movements';

const from = new Date('2026-11-01T04:00:00Z');
const until = new Date('2026-12-01T05:00:00Z');
const scope = { tenantId: 'tenant', accountId: 'bank', currency: 'USD', from, until };
const adjustment = { fechaOperacion: from, moneda: 'USD', monto: '2.50' };

describe('readBankAdjustmentMovements', () => {
  it('uses the effective date and original amount with the applicable sign', async () => {
    const findMany = vi.fn().mockResolvedValue([
      { ...adjustment, ajusteId: '1', tipo: 'ingreso' },
      { ...adjustment, ajusteId: '2', tipo: 'egreso' },
    ]);
    await expect(readBankAdjustmentMovements({ ajusteBancario: { findMany } } as never, scope))
      .resolves.toEqual([
        { id: 'ajuste:1', at: from, delta: '2.5', currency: 'USD' },
        { id: 'ajuste:2', at: from, delta: '-2.5', currency: 'USD' },
      ]);
    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        tenantId: 'tenant', cuentaId: 'bank', cuentaBancaria: { tenantId: 'tenant' },
        fechaOperacion: { gte: from, lt: until },
      },
    }));
  });

  it('rejects an unknown direction', async () => {
    const findMany = vi.fn().mockResolvedValue([{ ...adjustment, ajusteId: '1', tipo: 'otro' }]);
    await expect(readBankAdjustmentMovements({ ajusteBancario: { findMany } } as never, scope))
      .rejects.toThrow('Ajuste bancario no verificable');
  });
});
