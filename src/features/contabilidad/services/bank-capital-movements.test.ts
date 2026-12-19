import { describe, expect, it, vi } from 'vitest';
import { readBankCapitalMovements } from './bank-capital-movements';

const from = new Date('2026-11-01T04:00:00Z');
const until = new Date('2026-12-01T05:00:00Z');
const scope = { tenantId: 'tenant', accountId: 'bank', currency: 'CUP', from, until };

describe('bank capital movements', () => {
  it('reads capital and external debt receipts and counts direct repayments once', async () => {
    const injections = vi.fn().mockResolvedValue([
      { id: '1', fechaRegistro: from, montoRecibido: '100', moneda: 'CUP' },
      { id: '2', fechaRegistro: from, montoRecibido: '40', moneda: 'CUP' },
    ]);
    const payments = vi.fn().mockResolvedValue([
      { id: '3', fechaPago: from, montoPagado: '20', inyeccion: { moneda: 'CUP' } },
    ]);
    const result = await readBankCapitalMovements({
      inyeccionCapital: { findMany: injections }, pagoDeuda: { findMany: payments },
    } as never, scope);
    expect(result.map(({ id, delta }) => [id, delta])).toEqual([
      ['inyeccion:1', '100'], ['inyeccion:2', '40'], ['pago-deuda-externa:3', '-20'],
    ]);
    expect(injections).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ fechaRegistro: { gte: from, lt: until } }),
    }));
    expect(payments).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ fechaPago: { gte: from, lt: until } }),
    }));
  });

  it('rejects a direct repayment against debt in a different currency', async () => {
    await expect(readBankCapitalMovements({
      inyeccionCapital: { findMany: vi.fn().mockResolvedValue([]) },
      pagoDeuda: { findMany: vi.fn().mockResolvedValue([
        { id: 'legacy', fechaPago: from, montoPagado: '20', inyeccion: { moneda: 'USD' } },
      ]) },
    } as never, scope)).rejects.toThrow('Movimiento de capital o deuda externa no verificable');
  });
});
