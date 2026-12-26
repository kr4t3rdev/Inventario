import { describe, expect, it, vi } from 'vitest';
import { resolveCurrentDocumentMoneyFx, type CurrentDocumentFxTx } from '../temporal-current-document-fx';
import type { OriginalSnapshotInput } from '../temporal-original-snapshot';
const dt = (value: string) => new Date(value);
const event = dt('2026-12-01T12:00Z');
const capturedAt = dt('2026-12-01T12:00:01Z');
const earlier = dt('2026-11-30T00:00Z');
const input = (patch: Partial<OriginalSnapshotInput> = {}): OriginalSnapshotInput => ({
  tenantId: 't', kind: 'SALE', id: 's', saleId: 's', documentEffectiveAt: event, capturedAt,
  sourceRecordedAt: event, source: 'WRITER_DOCUMENT_SNAPSHOT_V1', sourceRef: 'writer:s', scope: 'PRODUCT_ONLY',
  currency: 'CUP', scale: 2, totalMinor: '100', merchandiseSubtotalMinor: '100', combinedDiscountMinor: '0',
  taxMinor: '0', transportMinor: '0', ...patch,
});
function fixture() {
  const tenantAccountingPolicy = { findUnique: vi.fn().mockResolvedValue({ functionalCurrencyCode: 'USD', createdAt: earlier, updatedAt: earlier }) };
  const tasa = { toFixed: vi.fn(() => '0.123456789012345678901234567891'), toNumber: vi.fn(() => { throw new Error('must not Number'); }) };
  const record = { tasaId: 'rate', monedaOrigenId: 'CUP', monedaDestino: 'USD', tasa,
    fechaVigencia: earlier, createdAt: earlier, updatedAt: dt('2026-11-30T01:00Z') };
  const tasaCambio = { findFirst: vi.fn().mockResolvedValue(record) };
  return { tx: { tenantAccountingPolicy, tasaCambio } as unknown as CurrentDocumentFxTx, tenantAccountingPolicy, tasaCambio, tasa, record };
}
describe('resolveCurrentDocumentMoneyFx', () => {
  it('reads exact direct documentary rate available at the fresh event and captures actual source chronology', async () => {
    const f = fixture();
    expect(await resolveCurrentDocumentMoneyFx(f.tx, input())).toEqual({
      functionalCurrency: 'USD', rate: { source: 'DOCUMENTARY_FX_SNAPSHOT_V1', documentKind: 'SALE', documentId: 's',
        originalCurrency: 'CUP', functionalCurrency: 'USD', rateDecimal: '0.123456789012345678901234567891',
        rateEffectiveAt: earlier, rateRecordedAt: f.record.updatedAt, capturedAt, rateSourceRef: 'rate' },
    });
    expect(f.tasaCambio.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: { monedaOrigenId: 'CUP', monedaDestino: 'USD', fechaVigencia: { lte: event },
        createdAt: { lte: event }, updatedAt: { lte: event } },
    }));
    expect(f.tasa.toNumber).not.toHaveBeenCalled();
  });
  it('ignores missing or later policies, no current default or catalog lookup', async () => {
    const f = fixture();
    f.tenantAccountingPolicy.findUnique.mockResolvedValueOnce(null);
    expect(await resolveCurrentDocumentMoneyFx(f.tx, input())).toEqual({ functionalCurrency: null, rate: null });
    f.tenantAccountingPolicy.findUnique.mockResolvedValueOnce({ functionalCurrencyCode: 'USD', createdAt: earlier, updatedAt: capturedAt });
    expect(await resolveCurrentDocumentMoneyFx(f.tx, input())).toEqual({ functionalCurrency: null, rate: null });
    expect(f.tasaCambio.findFirst).not.toHaveBeenCalled();
  });
  it('same documented currency requires no fabricated rate; unknown original also avoids rate lookup', async () => {
    const f = fixture();
    f.tenantAccountingPolicy.findUnique.mockResolvedValueOnce({ functionalCurrencyCode: 'CUP', createdAt: earlier, updatedAt: earlier });
    expect(await resolveCurrentDocumentMoneyFx(f.tx, input())).toEqual({ functionalCurrency: 'CUP', rate: null });
    expect(await resolveCurrentDocumentMoneyFx(f.tx, input({ currency: null }))).toEqual({ functionalCurrency: 'USD', rate: null });
    expect(f.tasaCambio.findFirst).not.toHaveBeenCalled();
  });
  it('does not use missing or late-mutated rate or a rate with another pair', async () => {
    const f = fixture();
    for (const row of [null, { ...f.record, updatedAt: capturedAt }, { ...f.record, monedaOrigenId: 'EUR' }]) {
      f.tasaCambio.findFirst.mockResolvedValueOnce(row);
      expect(await resolveCurrentDocumentMoneyFx(f.tx, input())).toEqual({ functionalCurrency: 'USD', rate: null });
    }
  });
  it('rejects historical reconstruction path rather than consulting a retroactive catalog', async () => {
    const f = fixture();
    await expect(resolveCurrentDocumentMoneyFx(f.tx, input({ source: 'HISTORICAL_VERSIONED_DOCUMENT_EVIDENCE_V1' }))).rejects.toThrow();
    expect(f.tenantAccountingPolicy.findUnique).not.toHaveBeenCalled();
    expect(f.tasaCambio.findFirst).not.toHaveBeenCalled();
  });
});
