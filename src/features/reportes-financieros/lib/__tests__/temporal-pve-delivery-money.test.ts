import { describe, expect, it } from 'vitest';
import { buildPveOrderMoneyEvidence } from '../temporal-pve-order-money';
import { revisePveOrderMoneyEvidence } from '../temporal-pve-order-revision';
import { projectConfirmedPveDeliveryMoney } from '../temporal-pve-delivery-money';

const createdAt = new Date('2026-12-01T11:00:00Z');
const editedAt = new Date('2026-12-01T12:00:00Z');
const deliveredAt = new Date('2026-12-02T10:00:00Z');
const capturedAt = new Date('2026-12-02T10:00:01Z');
const items = [{ id: 'line1', productoId: 'p1', cantidad: 2, precioUnitario: 500, total: 1000 }];
const before = { tenantId: 't1', ventaId: 'v1', estado: 'PEDIDO', deletedAt: null, ventaPadreId: null,
  createdAt, total: 950, descuento: 100, items };
const created = buildPveOrderMoneyEvidence({ tenantId: 't1', orderId: 'v1', recordedAt: createdAt, capturedAt: createdAt,
  source: 'PVE_DIRECT_ORDER_CREATE_V1', document: before,
  documented: { currency: 'CUP', scale: 2, subtotalMinor: '1000', discountMinor: '100', taxMinor: '0', transportMinor: '50', totalMinor: '950' } })!;
const after = { ...before, total: 850, descuento: 200 };
const latest = { ...revisePveOrderMoneyEvidence({ tenantId: 't1', orderId: 'v1', before, after,
  previous: { ...created, evidenceId: 'e1' }, recordedAt: editedAt, capturedAt: editedAt })!, evidenceId: 'e2' };
const confirmed = { ...after, estado: 'ENTREGADA', costoVentaFecha: deliveredAt };
const input = { tenantId: 't1', orderId: 'v1', internalDeliveryClaimed: true, confirmed, latest, effectiveAt: deliveredAt, capturedAt };

describe('project PVE money only after internal delivery confirmation', () => {
  it('uses actual recorded delivery day and latest valid evidence, not created/edited/invoiced date', () => {
    expect(projectConfirmedPveDeliveryMoney(input)).toEqual({ tenantId: 't1', kind: 'SALE', id: 'v1', saleId: 'v1',
      documentEffectiveAt: deliveredAt, capturedAt, sourceRecordedAt: editedAt, source: 'WRITER_DOCUMENT_SNAPSHOT_V1',
      sourceRef: `pve-order-evidence:e2:2:${latest.evidenceFingerprint}`, scope: 'PRODUCT_ONLY', currency: 'CUP', scale: 2,
      totalMinor: '850', merchandiseSubtotalMinor: '1000', combinedDiscountMinor: '200', taxMinor: '0', transportMinor: '50' });
  });
  it('leaves legacy order and missing or conflicting latest evidence unresolved, not using previous version', () => {
    expect(projectConfirmedPveDeliveryMoney({ ...input, latest: null })).toBeNull();
    expect(projectConfirmedPveDeliveryMoney({ ...input, latest: { ...created, evidenceId: 'e1' } })).toBeNull();
    expect(projectConfirmedPveDeliveryMoney({ ...input, latest: { ...latest, evidenceFingerprint: 'broken' } })).toBeNull();
  });
  it('never creates a sale before the actual state claim, on replay/facturation or for mismatched identity', () => {
    expect(projectConfirmedPveDeliveryMoney({ ...input, internalDeliveryClaimed: false })).toBeNull();
    for (const row of [{ ...confirmed, estado: 'PEDIDO' }, { ...confirmed, estado: 'FACTURADA' },
      { ...confirmed, estado: 'ANULADA' }, { ...confirmed, ventaId: 'v2' }, { ...confirmed, tenantId: 't2' }]) {
      expect(projectConfirmedPveDeliveryMoney({ ...input, confirmed: row })).toBeNull();
    }
  });
  it('rejects uncertain or contradictory chronology rather than substituting current date', () => {
    expect(projectConfirmedPveDeliveryMoney({ ...input, confirmed: { ...confirmed, costoVentaFecha: null } })).toBeNull();
    expect(projectConfirmedPveDeliveryMoney({ ...input, effectiveAt: editedAt })).toBeNull();
    expect(projectConfirmedPveDeliveryMoney({ ...input, capturedAt: editedAt })).toBeNull();
    expect(projectConfirmedPveDeliveryMoney({ ...input, effectiveAt: createdAt, confirmed: { ...confirmed, costoVentaFecha: createdAt } })).toBeNull();
  });
});
