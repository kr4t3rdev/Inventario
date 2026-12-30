import { describe, expect, it, vi } from 'vitest';
import { appendCurrentMoneySnapshot, type MoneySnapshotTx } from '../temporal-money-snapshot-repository';
import type { OriginalSnapshotInput } from '../temporal-original-snapshot';
const effective = new Date('2026-12-01T12:00Z');
const capture = new Date('2026-12-01T12:00:01Z');
const input = (patch: Partial<OriginalSnapshotInput> = {}): OriginalSnapshotInput => ({
  tenantId: 't', kind: 'SALE', id: 's', saleId: 's', documentEffectiveAt: effective,
  capturedAt: capture, sourceRecordedAt: effective, source: 'WRITER_DOCUMENT_SNAPSHOT_V1', sourceRef: 'writer:s',
  scope: 'PRODUCT_ONLY', currency: 'CUP', scale: 2, totalMinor: '950',
  merchandiseSubtotalMinor: '1000', combinedDiscountMinor: '50', taxMinor: '0', transportMinor: '0',
  ...patch,
});
function fixture() {
  const venta = { findFirst: vi.fn().mockResolvedValue({
    ventaId: 's', costoVentaFecha: effective, total: 950, estado: 'FACTURADA', deletedAt: null, ventaPadreId: null,
  }) };
  const devolucionVenta = { findFirst: vi.fn().mockResolvedValue({
    devolucionId: 'r', ventaId: 's', createdAt: effective, total: 950, moneda: 'CUP', estado: 'REGISTRADA',
  }) };
  let stored: { snapshotId: string; evidenceFingerprint: string } | null = null;
  const temporalDocumentMoneySnapshot = {
    createMany: vi.fn(async ({ data }: { data: { evidenceFingerprint: string } }) => {
      if (stored) return { count: 0 };
      stored = { snapshotId: 'snapshot', evidenceFingerprint: data.evidenceFingerprint };
      return { count: 1 };
    }),
    findFirst: vi.fn(async () => stored),
  };
  const tx = { venta, devolucionVenta, temporalDocumentMoneySnapshot } as unknown as MoneySnapshotTx;
  return { tx, venta, devolucionVenta, temporalDocumentMoneySnapshot };
}
describe('appendCurrentMoneySnapshot', () => {
  it('verifies persisted fresh sale then appends one immutable typed row', async () => {
    const { tx, venta, temporalDocumentMoneySnapshot: db } = fixture();
    expect(await appendCurrentMoneySnapshot(tx, input(), 'CUP', null)).toEqual({ status: 'CREATED', snapshotId: 'snapshot' });
    expect(venta.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { tenantId: 't', ventaId: 's' } }));
    expect(db.createMany).toHaveBeenCalledWith({
      data: expect.objectContaining({ documentId: 's', revision: 1, totalMinor: '950', originalScale: 2, fxBasis: 'SAME_CURRENCY' }),
      skipDuplicates: true,
    });
    expect(db.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { tenantId: 't', kind: 'SALE', documentId: 's', revision: 1 } }));
  });
  it('preserves return own date/currency and N/D foreign rate without blocking document', async () => {
    const { tx, devolucionVenta, temporalDocumentMoneySnapshot: db } = fixture();
    const refund = input({ kind: 'RETURN', id: 'r', scope: 'UNVERIFIED', sourceRef: 'writer:r' });
    expect(await appendCurrentMoneySnapshot(tx, refund, 'USD', null)).toMatchObject({ status: 'CREATED' });
    expect(devolucionVenta.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { tenantId: 't', devolucionId: 'r' } }));
    expect(db.createMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({
      kind: 'RETURN', documentId: 'r', saleId: 's', totalMinor: '950', fxStatus: 'NOT_AVAILABLE', rateDecimal: null,
      merchandiseNetMinor: null,
    }) }));
  });
  it('same immutable evidence replays despite later capture; different evidence cannot overwrite revision', async () => {
    const { tx, temporalDocumentMoneySnapshot: db } = fixture();
    await appendCurrentMoneySnapshot(tx, input(), 'CUP', null);
    expect(await appendCurrentMoneySnapshot(tx, input({ capturedAt: new Date('2026-12-02T00:00Z') }), 'CUP', null))
      .toEqual({ status: 'REPLAY', snapshotId: 'snapshot' });
    await expect(appendCurrentMoneySnapshot(tx, input(), 'USD', null)).rejects.toThrow(/EVIDENCIA_DOCUMENTAL_EN_CONFLICTO/);
    expect(db.createMany).toHaveBeenCalledTimes(3);
  });
  it('rejects historical source path before repository reads/writes', async () => {
    const { tx, venta, temporalDocumentMoneySnapshot: db } = fixture();
    await expect(appendCurrentMoneySnapshot(tx, input({ source: 'HISTORICAL_VERSIONED_DOCUMENT_EVIDENCE_V1' }), null, null)).rejects.toThrow();
    expect(venta.findFirst).not.toHaveBeenCalled();
    expect(db.createMany).not.toHaveBeenCalled();
  });
  it('does not create row when persisted identity, amount, lifecycle or own-date return mismatch', async () => {
    const { tx, venta, devolucionVenta, temporalDocumentMoneySnapshot: db } = fixture();
    venta.findFirst.mockResolvedValueOnce({ ventaId: 's', costoVentaFecha: capture, total: 950, estado: 'FACTURADA', deletedAt: null, ventaPadreId: null });
    await expect(appendCurrentMoneySnapshot(tx, input(), 'CUP', null)).rejects.toThrow();
    await expect(appendCurrentMoneySnapshot(tx, input({ totalMinor: '999' }), 'CUP', null)).rejects.toThrow();
    devolucionVenta.findFirst.mockResolvedValueOnce({ devolucionId: 'r', ventaId: 'old', createdAt: effective, total: 950, moneda: 'USD', estado: 'REGISTRADA' });
    await expect(appendCurrentMoneySnapshot(tx, input({ kind: 'RETURN', id: 'r' }), 'CUP', null)).rejects.toThrow();
    expect(db.createMany).not.toHaveBeenCalled();
  });
  it('propagates actual persistence errors; missing FX is not a reason to swallow DB errors', async () => {
    const { tx, temporalDocumentMoneySnapshot: db } = fixture();
    db.createMany.mockRejectedValueOnce(new Error('db failure'));
    await expect(appendCurrentMoneySnapshot(tx, input(), 'USD', null)).rejects.toThrow('db failure');
  });
});
