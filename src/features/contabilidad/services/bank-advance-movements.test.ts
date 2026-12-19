import { describe, expect, it, vi } from 'vitest';
import { readBankAdvanceMovements } from './bank-advance-movements';

const from = new Date('2026-11-01T04:00:00Z');
const until = new Date('2026-12-01T05:00:00Z');
const scope = { tenantId: 'tenant', accountId: 'bank', currency: 'CUP', from, until };
const row = { movimientoId: 'advance', moneda: 'CUP', monto: '40', tipoMovimiento: 'ENTREGA' };
const entry = { origenId: 'advance', fecha: from, estado: 'CONTABILIZADO', replayRunId: null };

describe('bank advance movements', () => {
  it('uses the effective posting date and limits the source to treasury movements', async () => {
    const findMany = vi.fn().mockResolvedValue([row]);
    const db = { anticipoMovimiento: { findMany }, asiento: {
      findMany: vi.fn().mockResolvedValue([entry]),
    } };
    await expect(readBankAdvanceMovements(db as never, scope)).resolves.toEqual([
      { id: 'anticipo:advance', at: from, delta: '-40', currency: 'CUP' },
    ]);
    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { cuentaId: 'bank', anticipo: { tenantId: 'tenant' },
        tipoMovimiento: { in: ['RECEPCION', 'ENTREGA', 'DEVOLUCION', 'REINTEGRO'] } },
    }));
    db.asiento.findMany.mockResolvedValue([{ ...entry, fecha: until }]);
    await expect(readBankAdvanceMovements(db as never, scope)).resolves.toEqual([]);
  });

  it('rejects a row without a verified original posting date', async () => {
    const db = { anticipoMovimiento: { findMany: vi.fn().mockResolvedValue([row]) },
      asiento: { findMany: vi.fn().mockResolvedValue([]) } };
    await expect(readBankAdvanceMovements(db as never, scope)).rejects.toThrow('Fecha efectiva');
    db.asiento.findMany.mockResolvedValue([{ ...entry, replayRunId: 'replay' }]);
    await expect(readBankAdvanceMovements(db as never, scope)).rejects.toThrow('Fecha efectiva');
  });
});
