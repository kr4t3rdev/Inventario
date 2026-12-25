import { describe, expect, it } from 'vitest';
import { buildPveOrderMoneyEvidence } from '../temporal-pve-order-money';
import { revisePveOrderMoneyEvidence } from '../temporal-pve-order-revision';

const createdAt = new Date('2026-12-01T11:00:00Z');
const capturedAt = new Date('2026-12-01T11:00:01Z');
const editedAt = new Date('2026-12-01T12:00:00Z');
const items = [{ id: 'line-1', productoId: 'p1', cantidad: 2, precioUnitario: 500, total: 1000 }];
const before = { tenantId: 't1', ventaId: 'v1', estado: 'PEDIDO', deletedAt: null, ventaPadreId: null,
  createdAt, total: 950, descuento: 100, items };
const original = buildPveOrderMoneyEvidence({ tenantId: 't1', orderId: 'v1', recordedAt: createdAt, capturedAt,
  source: 'PVE_DIRECT_ORDER_CREATE_V1', document: before,
  documented: { currency: 'CUP', scale: 2, subtotalMinor: '1000', discountMinor: '100', taxMinor: '0', transportMinor: '50', totalMinor: '950' } })!;
const previous = { ...original, evidenceId: 'e1' };
const after = { ...before, total: 850, descuento: 200 };
const input = { tenantId: 't1', orderId: 'v1', before, after, previous, recordedAt: editedAt, capturedAt: editedAt };

describe('PVE financial edit evidence revision', () => {
  it('appends a revision using prior accredited components, exact successful discount change and true dates', () => {
    const revision = revisePveOrderMoneyEvidence(input);
    expect(revision).toMatchObject({ tenantId: 't1', orderId: 'v1', revision: 2, source: 'PVE_DIRECT_ORDER_DISCOUNT_EDIT_V1',
      sourceRecordedAt: editedAt, capturedAt: editedAt, supersedesId: 'e1', supersedesRevision: 1,
      supersedesRecordedAt: createdAt, transportMinor: '50', combinedDiscountMinor: '200', merchandiseSubtotalMinor: '1000',
      taxMinor: '0', totalMinor: '850', originalCurrency: 'CUP', originalScale: 2, lineFingerprint: original.lineFingerprint });
    expect(revision?.evidenceFingerprint).not.toBe(original.evidenceFingerprint);
    expect(previous.revision).toBe(1);
  });
  it('does not create retroactive transport or currency proof for old, absent or inconsistent prior evidence', () => {
    expect(revisePveOrderMoneyEvidence({ ...input, previous: null })).toBeNull();
    expect(revisePveOrderMoneyEvidence({ ...input, previous: { ...previous, transportMinor: '51' } })).toBeNull();
    expect(revisePveOrderMoneyEvidence({ ...input, before: { ...before, total: 949 } })).toBeNull();
  });
  it('does not append for unchanged financial facts or an invalid net/discount/line change', () => {
    expect(revisePveOrderMoneyEvidence({ ...input, after: before })).toBeNull();
    expect(revisePveOrderMoneyEvidence({ ...input, after: { ...after, total: 849 } })).toBeNull();
    expect(revisePveOrderMoneyEvidence({ ...input, after: { ...after, descuento: 1100, total: 0 } })).toBeNull();
    expect(revisePveOrderMoneyEvidence({ ...input, after: { ...after, items: [{ ...items[0], productoId: 'p2' }] } })).toBeNull();
  });
  it('requires same pending tenant/order and unambiguous chronology', () => {
    expect(revisePveOrderMoneyEvidence({ ...input, after: { ...after, estado: 'ENTREGADA' } })).toBeNull();
    expect(revisePveOrderMoneyEvidence({ ...input, after: { ...after, tenantId: 't2' } })).toBeNull();
    expect(revisePveOrderMoneyEvidence({ ...input, recordedAt: createdAt })).toBeNull();
    expect(revisePveOrderMoneyEvidence({ ...input, capturedAt })).toBeNull();
  });
});
