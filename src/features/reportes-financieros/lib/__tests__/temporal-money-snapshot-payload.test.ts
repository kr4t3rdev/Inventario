import { describe, expect, it } from 'vitest';
import { buildDocumentaryOriginalSnapshot } from '../temporal-original-snapshot';
import { buildMoneySnapshotPayload } from '../temporal-money-snapshot-payload';
import type { DocumentaryRateRecord } from '../temporal-document-rate-record';
const dt = (value: string) => new Date(value);
function original(currency: string | null = 'CUP', capture = '2026-12-01T12:00:01Z') {
  return buildDocumentaryOriginalSnapshot({
    tenantId: 't', kind: 'SALE', id: 's', saleId: 's',
    documentEffectiveAt: dt('2026-12-01T12:00Z'), capturedAt: dt(capture),
    sourceRecordedAt: dt('2026-12-01T12:00Z'), source: 'WRITER_DOCUMENT_SNAPSHOT_V1', sourceRef: 'writer:s',
    scope: 'PRODUCT_ONLY', currency, scale: 2, totalMinor: '950',
    merchandiseSubtotalMinor: '1000', combinedDiscountMinor: '100', taxMinor: '20', transportMinor: '30',
  });
}
function rate(patch: Partial<DocumentaryRateRecord> = {}): DocumentaryRateRecord {
  return { source: 'DOCUMENTARY_FX_SNAPSHOT_V1', documentKind: 'SALE', documentId: 's',
    originalCurrency: 'CUP', functionalCurrency: 'USD', rateDecimal: '0.12500',
    rateEffectiveAt: dt('2026-11-30T00:00Z'), rateRecordedAt: dt('2026-11-30T04:00Z'),
    capturedAt: dt('2026-12-01T12:00:01Z'), rateSourceRef: 'rate', ...patch };
}
describe('buildMoneySnapshotPayload', () => {
  it('maps exact original and proven components, same currency unit identity without fabricated rate', () => {
    const row = buildMoneySnapshotPayload(original(), 'CUP', null);
    expect(row).toMatchObject({ tenantId: 't', documentId: 's', revision: 1, contractVersion: 1,
      originalStatus: 'ACCREDITED', originalCurrency: 'CUP', originalScale: 2, totalMinor: '950',
      componentsStatus: 'ACCREDITED', merchandiseNetMinor: '900', otherNetMinor: '0',
      taxMinor: '20', transportMinor: '30', combinedDiscountMinor: '100',
      fxStatus: 'ACCREDITED', functionalCurrency: 'CUP', functionalScale: 4, fxBasis: 'SAME_CURRENCY',
      rateDecimal: null, rateSourceRef: null, rateNumerator: null, rateDenominator: null,
    });
  });
  it('preserves original totals and known historical policy but missing foreign rate stays N/D', () => {
    expect(buildMoneySnapshotPayload(original(), 'USD', null)).toMatchObject({
      originalStatus: 'ACCREDITED', totalMinor: '950', fxStatus: 'NOT_AVAILABLE',
      functionalCurrency: 'USD', functionalScale: 4, fxBasis: null, rateDecimal: null,
    });
    expect(buildMoneySnapshotPayload(original(), null, null)).toMatchObject({
      originalStatus: 'ACCREDITED', fxStatus: 'NOT_AVAILABLE', functionalCurrency: null, functionalScale: null,
    });
  });
  it('captures authorized direct exact rate, binds timestamps and rejects capture mismatch', () => {
    expect(buildMoneySnapshotPayload(original(), 'USD', rate())).toMatchObject({
      fxStatus: 'ACCREDITED', fxBasis: 'DOCUMENTARY_RATE', rateDecimal: '0.125',
      rateNumerator: '1', rateDenominator: '8', rateEffectiveAt: dt('2026-11-30T00:00Z'),
      rateRecordedAt: dt('2026-11-30T04:00Z'), rateSourceRef: 'rate',
    });
    expect(buildMoneySnapshotPayload(original(), 'USD', rate({ capturedAt: dt('2026-12-02T00:00Z') }))).toMatchObject({
      fxStatus: 'CONFLICT', rateDecimal: null, fxBasis: null,
    });
  });
  it('fingerprints persisted substantive evidence, retains actual capture, never changes identity on retry', () => {
    const first = buildMoneySnapshotPayload(original(), 'USD', rate());
    const next = buildMoneySnapshotPayload(original('CUP', '2026-12-02T00:00Z'), 'USD',
      rate({ capturedAt: dt('2026-12-02T00:00Z'), rateDecimal: '0.125' }));
    expect(next.evidenceFingerprint).toBe(first.evidenceFingerprint);
    expect(next.capturedAt).not.toEqual(first.capturedAt);
    expect(buildMoneySnapshotPayload(original(), 'USD', null).evidenceFingerprint).not.toBe(first.evidenceFingerprint);
    expect(buildMoneySnapshotPayload(original(), 'USD', rate({ rateSourceRef: 'new-evidence' })).evidenceFingerprint).not.toBe(first.evidenceFingerprint);
  });
  it('does not make unknown original into zero or functional value', () => {
    expect(buildMoneySnapshotPayload(original(null), 'CUP', null)).toMatchObject({
      originalStatus: 'NOT_AVAILABLE', totalMinor: null, originalScale: null,
      componentsStatus: 'NOT_AVAILABLE', merchandiseNetMinor: null, fxStatus: 'NOT_AVAILABLE', rateDecimal: null,
    });
  });
});
