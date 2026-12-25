import { describe, expect, it } from 'vitest';
import { buildDocumentaryOriginalSnapshot } from '../temporal-original-snapshot';
import { buildMoneySnapshotPayload } from '../temporal-money-snapshot-payload';
import { verifyMoneySnapshotFingerprint } from '../temporal-money-snapshot-fingerprint';

const effective = new Date('2026-12-01T12:00Z');
const capturedAt = new Date('2026-12-01T12:00:01Z');
const payload = () => buildMoneySnapshotPayload(buildDocumentaryOriginalSnapshot({
  tenantId: 't', kind: 'SALE', id: 's', saleId: 's', documentEffectiveAt: effective, capturedAt,
  sourceRecordedAt: effective, source: 'WRITER_DOCUMENT_SNAPSHOT_V1', sourceRef: 'writer:s', scope: 'PRODUCT_ONLY',
  currency: 'CUP', scale: 2, totalMinor: '950', merchandiseSubtotalMinor: '1000', combinedDiscountMinor: '50',
  taxMinor: '0', transportMinor: '0',
}), 'USD', {
  source: 'DOCUMENTARY_FX_SNAPSHOT_V1', documentKind: 'SALE', documentId: 's', originalCurrency: 'CUP',
  functionalCurrency: 'USD', rateDecimal: '0.1250', rateEffectiveAt: effective, rateRecordedAt: effective,
  capturedAt, rateSourceRef: 'test-rate',
});
const decimal = (value: string) => ({ toFixed: () => value, toNumber: () => { throw new Error('No Number'); } });

describe('verifyMoneySnapshotFingerprint', () => {
  it('recomputes exact persisted evidence including Prisma Decimal representations', () => {
    const row = payload();
    expect(verifyMoneySnapshotFingerprint(row)).toBe(true);
    const persisted = {
      ...row, snapshotId: 'id', totalMinor: decimal('950'), merchandiseSubtotalMinor: decimal('1000'),
      merchandiseNetMinor: decimal('950'), combinedDiscountMinor: decimal('50'),
      taxMinor: decimal('0'), transportMinor: decimal('0'), otherNetMinor: decimal('0'),
      rateDecimal: decimal('0.125000'), rateNumerator: decimal('1'), rateDenominator: decimal('8'),
    };
    expect(verifyMoneySnapshotFingerprint(persisted)).toBe(true);
  });
  it('detects changed substantive evidence, including original scale, source, timestamp and FX', () => {
    const row = payload();
    for (const patch of [{ originalScale: 0 }, { totalMinor: '951' }, { rateNumerator: '2' },
      { documentEffectiveAt: capturedAt }, { sourceRef: 'other' }, { functionalCurrency: 'EUR' }]) {
      expect(verifyMoneySnapshotFingerprint({ ...row, ...patch })).toBe(false);
    }
  });
  it('rejects missing/invalid evidence, not reconstructing a hash with guessed values', () => {
    const row = payload();
    expect(verifyMoneySnapshotFingerprint({ ...row, originalScale: undefined })).toBe(false);
    expect(verifyMoneySnapshotFingerprint({ ...row, rateDecimal: decimal('1e-2') })).toBe(false);
    expect(verifyMoneySnapshotFingerprint({ ...row, evidenceFingerprint: 'invalid' })).toBe(false);
  });
  it('does not use revision, synthetic ID or actual capture time to reinterpret identical evidence', () => {
    const row = payload();
    expect(verifyMoneySnapshotFingerprint({ ...row, snapshotId: 'new', revision: 2,
      supersedesId: 'prior', supersedesRevision: 1, capturedAt: new Date('2026-12-25T00:00Z') })).toBe(true);
  });
});
