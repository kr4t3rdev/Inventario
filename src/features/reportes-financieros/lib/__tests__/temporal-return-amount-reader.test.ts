import { describe, expect, it, vi } from 'vitest';
import { readReturnDocumentaryAmounts, type ReturnDocumentaryAmountDb } from '../temporal-return-amount-reader';
import type { TemporalProductFact } from '../temporal-product-facts';

const at = new Date('2026-12-01T14:00:00Z');
const refund = (id: string, saleId = 'v'): TemporalProductFact => ({
  kind: 'RETURN', id, saleId, at, dateSource: 'createdAt', salePointOfSaleId: 'pv',
});
const row = (id: string, total: number | null, moneda: string | null = 'CUP') => ({
  devolucionId: id, ventaId: 'v', createdAt: at, total, moneda,
});
function fixture(rows: unknown[]) {
  const read = vi.fn().mockResolvedValue(rows);
  const db = { devolucionVenta: { findMany: read } } as unknown as ReturnDocumentaryAmountDb;
  return { db, read };
}

describe('readReturnDocumentaryAmounts', () => {
  it('reads only selected return identities and persisted original amounts within the supplied snapshot', async () => {
    const { db, read } = fixture([row('d2', 0, 'USD'), row('d1', 2147483647)]);
    const result = await readReturnDocumentaryAmounts(db, 'tenant', [
      { ...refund('v1'), kind: 'SALE', dateSource: 'costoVentaFecha' },
      refund('d1'), refund('d2'),
    ]);
    expect(read).toHaveBeenCalledWith({
      where: { tenantId: 'tenant', estado: 'REGISTRADA', devolucionId: { in: ['d1', 'd2'] } },
      select: { devolucionId: true, ventaId: true, createdAt: true, total: true, moneda: true },
    });
    expect(result).toEqual({
      scope: 'RETURN_DOCUMENTARY_AMOUNTS_ONLY',
      amounts: [
        { kind: 'RETURN', id: 'd1', currency: 'CUP', amountMinor: '2147483647' },
        { kind: 'RETURN', id: 'd2', currency: 'USD', amountMinor: '0' },
      ],
      unresolvedSources: [],
    });
  });

  it('preserves missing and mismatched sources as unresolved, not substituted amounts', async () => {
    const { db } = fixture([
      { ...row('wrong-sale', 100), ventaId: 'other' },
      { ...row('wrong-date', 100), createdAt: new Date('2026-12-02T14:00:00Z') },
    ]);
    const result = await readReturnDocumentaryAmounts(db, 'tenant', [
      refund('missing'), refund('wrong-sale'), refund('wrong-date'),
    ]);
    expect(result.amounts).toEqual(['missing', 'wrong-sale', 'wrong-date'].map(id => ({
      kind: 'RETURN', id, currency: null, amountMinor: null,
    })));
    expect(result.unresolvedSources).toEqual([
      { id: 'missing', reason: 'MISSING_RETURN_SOURCE' },
      { id: 'wrong-sale', reason: 'RETURN_SOURCE_MISMATCH' },
      { id: 'wrong-date', reason: 'RETURN_SOURCE_MISMATCH' },
    ]);
  });

  it('does not infer currency or substitute missing, fractional or negative minor amount', async () => {
    const ids = ['no-currency', 'no-total', 'fraction', 'negative'];
    const { db } = fixture([
      row(ids[0], 100, null), row(ids[1], null), row(ids[2], 1.5), row(ids[3], -1),
    ]);
    const result = await readReturnDocumentaryAmounts(db, 'tenant', ids.map(id => refund(id)));
    expect(result.amounts).toEqual([
      { kind: 'RETURN', id: ids[0], currency: null, amountMinor: null },
      ...ids.slice(1).map(id => ({ kind: 'RETURN', id, currency: 'CUP', amountMinor: null })),
    ]);
    expect(result.unresolvedSources).toEqual([
      { id: ids[0], reason: 'MISSING_CURRENCY' },
      ...ids.slice(1).map(id => ({ id, reason: 'MISSING_OR_INVALID_AMOUNT' })),
    ]);
  });

  it('does not query if no return was selected and rejects duplicate selected return identity', async () => {
    const { db, read } = fixture([]);
    expect(await readReturnDocumentaryAmounts(db, 'tenant', [])).toEqual({
      scope: 'RETURN_DOCUMENTARY_AMOUNTS_ONLY', amounts: [], unresolvedSources: [],
    });
    await expect(readReturnDocumentaryAmounts(db, 'tenant', [refund('d'), refund('d')])).rejects.toThrow(RangeError);
    expect(read).not.toHaveBeenCalled();
  });
});
