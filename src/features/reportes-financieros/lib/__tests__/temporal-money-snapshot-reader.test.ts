import { describe, expect, it, vi } from 'vitest';
import { readSelectedMoneySnapshots, type MoneySnapshotReaderTx } from '../temporal-money-snapshot-reader';
import { buildDocumentaryOriginalSnapshot } from '../temporal-original-snapshot';
import { buildMoneySnapshotPayload } from '../temporal-money-snapshot-payload';
import type { TemporalProductFact } from '../temporal-product-facts';

const effective = new Date('2026-12-01T12:00Z');
const capturedAt = new Date('2026-12-01T12:00:01Z');
const sale: TemporalProductFact = {
  kind: 'SALE', id: 's', saleId: 's', at: effective, dateSource: 'costoVentaFecha', salePointOfSaleId: 'pv',
};
const refund: TemporalProductFact = {
  kind: 'RETURN', id: 'r', saleId: 'old', at: effective, dateSource: 'createdAt', salePointOfSaleId: 'pv',
};
const row = (fact = sale, currency: string | null = 'CUP') => ({
  ...buildMoneySnapshotPayload(buildDocumentaryOriginalSnapshot({
    tenantId: 't', kind: fact.kind, id: fact.id, saleId: fact.saleId, documentEffectiveAt: fact.at, capturedAt,
    sourceRecordedAt: fact.at, source: 'WRITER_DOCUMENT_SNAPSHOT_V1', sourceRef: 'writer:' + fact.id,
    scope: 'PRODUCT_ONLY', currency, scale: 2, totalMinor: '950', merchandiseSubtotalMinor: '1000',
    combinedDiscountMinor: '50', taxMinor: '0', transportMinor: '0',
  }), 'CUP', null), snapshotId: 'db-' + fact.id,
});
function fixture(rows: unknown[]) {
  const findMany = vi.fn().mockResolvedValue(rows);
  return { tx: { temporalDocumentMoneySnapshot: { findMany } } as unknown as MoneySnapshotReaderTx, findMany };
}
describe('readSelectedMoneySnapshots', () => {
  it('uses selected identities, preserves accredited original and functional scale and exact components', async () => {
    const f = fixture([row()]);
    const result = await readSelectedMoneySnapshots(f.tx, 't', [sale, refund]);
    expect(f.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { tenantId: 't', OR: [
      { kind: 'SALE', documentId: { in: ['s'] } }, { kind: 'RETURN', documentId: { in: ['r'] } },
    ] }, orderBy: { revision: 'desc' } }));
    expect(result.documents[0]).toMatchObject({ kind: 'SALE', id: 's', status: 'AVAILABLE',
      original: { currency: 'CUP', scale: 2, amountMinor: '950' },
      functional: { currency: 'CUP', scale: 4, valueMinor: { numerator: '95000', denominator: '1' } },
      components: { merchandiseNetMinor: '950', taxMinor: '0', transportMinor: '0' },
      states: { original: 'ACCREDITED', components: 'ACCREDITED', functional: 'ACCREDITED' },
    });
    expect(result.documents[1]).toMatchObject({ kind: 'RETURN', id: 'r', status: 'MISSING',
      original: { currency: null, scale: null, amountMinor: null } });
  });
  it('does not restore older evidence when a selected latest revision is conflicted or incomplete', async () => {
    const latest = { ...row(sale, null), revision: 2, snapshotId: 'latest', supersedesId: 'older', supersedesRevision: 1 };
    const f = fixture([latest, row()]);
    const result = await readSelectedMoneySnapshots(f.tx, 't', [sale]);
    expect(result.documents[0]).toMatchObject({ snapshotId: 'latest', status: 'UNRESOLVED',
      original: { currency: null, scale: null, amountMinor: null }, states: { original: 'NOT_AVAILABLE' } });
  });
  it('checks own document identity/date/hash rather than certifying altered or mismatched rows', async () => {
    for (const invalid of [{ ...row(), totalMinor: '951' }, { ...row(), saleId: 'other' },
      { ...row(), documentEffectiveAt: capturedAt }, { ...row(), tenantId: 'other' }]) {
      const result = await readSelectedMoneySnapshots(fixture([invalid]).tx, 't', [sale]);
      expect(result.documents[0]).toMatchObject({ status: 'UNRESOLVED', original: { amountMinor: null }, states: { original: 'CONFLICT', functional: 'CONFLICT' } });
    }
  });
  it('does not assign a rate to a return from the original sale and preserves absent rate N/D', async () => {
    const result = await readSelectedMoneySnapshots(fixture([row(refund, 'USD')]).tx, 't', [refund]);
    expect(result.documents[0]).toMatchObject({ kind: 'RETURN', status: 'AVAILABLE',
      original: { currency: 'USD', scale: 2, amountMinor: '950' },
      functional: { currency: 'CUP', scale: 4, valueMinor: null }, components: null,
      states: { original: 'ACCREDITED', components: 'NOT_APPLICABLE', functional: 'NOT_AVAILABLE' },
    });
  });
  it('does not query when no civil facts exist or duplicate selected identity', async () => {
    const f = fixture([]);
    expect((await readSelectedMoneySnapshots(f.tx, 't', [])).documents).toEqual([]);
    await expect(readSelectedMoneySnapshots(f.tx, 't', [sale, sale])).rejects.toThrow(RangeError);
    expect(f.findMany).not.toHaveBeenCalled();
  });
});
