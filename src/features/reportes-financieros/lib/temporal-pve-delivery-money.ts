import type { OriginalSnapshotInput } from './temporal-original-snapshot';
import type { PveOrderRow } from './temporal-pve-order-money';
import { matchesPveOrderEvidence, type StoredPveOrderEvidence } from './temporal-pve-order-revision';

/** The caller must supply the actual freshly claimed internal delivery and
 * latest persisted evidence from that transaction. No external receipt,
 * backfill, order/facturation date substitution, or FX rate inference. */
export function projectConfirmedPveDeliveryMoney(input: {
  tenantId: string; orderId: string; internalDeliveryClaimed: boolean;
  confirmed: PveOrderRow & { costoVentaFecha: Date | null }; latest: StoredPveOrderEvidence | null;
  effectiveAt: Date; capturedAt: Date;
}): OriginalSnapshotInput | null {
  const { tenantId, orderId, internalDeliveryClaimed, confirmed, latest, effectiveAt, capturedAt } = input;
  if (!internalDeliveryClaimed || !latest || latest.tenantId !== tenantId || latest.orderId !== orderId
    || !matchesPveOrderEvidence(latest, confirmed, 'ENTREGADA') || !confirmed.costoVentaFecha
    || !Number.isFinite(effectiveAt.getTime()) || !Number.isFinite(capturedAt.getTime())
    || confirmed.costoVentaFecha.getTime() !== effectiveAt.getTime() || capturedAt < effectiveAt
    || latest.capturedAt > effectiveAt) return null;
  return {
    tenantId, kind: 'SALE', id: orderId, saleId: orderId,
    documentEffectiveAt: effectiveAt, capturedAt, sourceRecordedAt: latest.sourceRecordedAt,
    source: 'WRITER_DOCUMENT_SNAPSHOT_V1',
    sourceRef: `pve-order-evidence:${latest.evidenceId}:${latest.revision}:${latest.evidenceFingerprint}`,
    scope: 'PRODUCT_ONLY', currency: latest.originalCurrency, scale: latest.originalScale,
    totalMinor: latest.totalMinor, merchandiseSubtotalMinor: latest.merchandiseSubtotalMinor,
    combinedDiscountMinor: latest.combinedDiscountMinor, taxMinor: latest.taxMinor, transportMinor: latest.transportMinor,
  };
}
