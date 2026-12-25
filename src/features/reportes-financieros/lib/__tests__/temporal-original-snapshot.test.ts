import { describe, expect, it } from 'vitest';
import { buildDocumentaryOriginalSnapshot, type OriginalSnapshotInput } from '../temporal-original-snapshot';
const dt = (value: string) => new Date(value);
const input = (patch: Partial<OriginalSnapshotInput> = {}): OriginalSnapshotInput => ({
  tenantId: 'tenant', kind: 'SALE', id: 's1', saleId: 's1', documentEffectiveAt: dt('2026-12-01T12:00Z'),
  capturedAt: dt('2026-12-01T12:00:01Z'), sourceRecordedAt: dt('2026-12-01T12:00Z'),
  source: 'WRITER_DOCUMENT_SNAPSHOT_V1', sourceRef: 'sale:s1', scope: 'PRODUCT_ONLY',
  currency: 'CUP', scale: 2, totalMinor: '950',
  merchandiseSubtotalMinor: '1000', combinedDiscountMinor: '100', taxMinor: '20', transportMinor: '30',
  ...patch,
});
describe('buildDocumentaryOriginalSnapshot', () => {
  it('keeps source currency/scale and post-discount total, separately reconciles components', () => {
    const snapshot = buildDocumentaryOriginalSnapshot(input());
    expect(snapshot).toMatchObject({
      contractVersion: 1, documentEffectiveAt: '2026-12-01T12:00:00.000Z', capturedAt: '2026-12-01T12:00:01.000Z',
      original: { status: 'ACCREDITED', currency: 'CUP', scale: 2, totalMinor: '950' },
      components: { status: 'VERIFIED', merchandiseNetMinor: '900', discountMinor: '100', taxMinor: '20', transportMinor: '30' },
    });
    expect(snapshot.evidenceFingerprint).toMatch(/^[a-f0-9]{64}$/);
  });
  it('keeps mixed documentary total independently, never allocates merchandise by residual', () => {
    expect(buildDocumentaryOriginalSnapshot(input({ scope: 'MIXED' }))).toMatchObject({
      original: { status: 'ACCREDITED', totalMinor: '950' },
      components: { status: 'NOT_APPLICABLE', merchandiseNetMinor: null },
    });
    expect(buildDocumentaryOriginalSnapshot(input({ taxMinor: null }))).toMatchObject({
      original: { totalMinor: '950' }, components: { status: 'INCOMPLETE', taxMinor: null },
    });
  });
  it('makes withheld or invalid documentary scale/currency N/D instead of inventing one', () => {
    for (const patch of [{ scale: null }, { currency: null }, { source: 'UNRESOLVED' as const }]) {
      const snapshot = buildDocumentaryOriginalSnapshot(input(patch));
      expect(snapshot.original).toMatchObject({ status: 'NOT_AVAILABLE', totalMinor: null });
      expect(snapshot.components.merchandiseNetMinor).toBeNull();
    }
    expect(buildDocumentaryOriginalSnapshot(input({ scale: 19 })).original.status).toBe('CONFLICT');
    expect(buildDocumentaryOriginalSnapshot(input({ totalMinor: '9.50' })).original.status).toBe('CONFLICT');
  });
  it('accepts documented legacy return only as own-date original scale 2, never sale attribution', () => {
    const refund = input({ kind: 'RETURN', id: 'r1', saleId: 'old-sale',
      source: 'LEGACY_RETURN_EXPLICIT_MINOR_V1', sourceRef: 'return:r1' });
    expect(buildDocumentaryOriginalSnapshot(refund)).toMatchObject({
      kind: 'RETURN', original: { status: 'ACCREDITED', scale: 2 }, components: { merchandiseNetMinor: null },
    });
    expect(buildDocumentaryOriginalSnapshot({ ...refund, scale: 0 }).original.status).toBe('CONFLICT');
    expect(buildDocumentaryOriginalSnapshot({ ...refund, kind: 'SALE', saleId: 'r1' }).original.status).toBe('CONFLICT');
  });
  it('keeps actual capture timestamp; replay same substantive evidence preserves fingerprint', () => {
    const first = buildDocumentaryOriginalSnapshot(input());
    const later = buildDocumentaryOriginalSnapshot(input({ capturedAt: dt('2026-12-25T00:00Z') }));
    expect(later.evidenceFingerprint).toBe(first.evidenceFingerprint);
    expect(later.capturedAt).not.toBe(first.capturedAt);
    expect(buildDocumentaryOriginalSnapshot(input({ scale: 0 })).evidenceFingerprint).not.toBe(first.evidenceFingerprint);
    expect(() => buildDocumentaryOriginalSnapshot(input({ capturedAt: dt('2026-11-30T00:00Z') }))).toThrow(RangeError);
  });
  it('distinguishes proven zero from unavailable and preserves exact large magnitude', () => {
    expect(buildDocumentaryOriginalSnapshot(input({ totalMinor: '0' })).original.totalMinor).toBe('0');
    const large = '99999999999999999999999999999999999999';
    expect(buildDocumentaryOriginalSnapshot(input({ totalMinor: large })).original.totalMinor).toBe(large);
    expect(buildDocumentaryOriginalSnapshot(input({ totalMinor: large + '9' })).original.status).toBe('CONFLICT');
  });
});
