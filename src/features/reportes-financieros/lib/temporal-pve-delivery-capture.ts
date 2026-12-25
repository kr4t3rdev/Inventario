import { projectConfirmedPveDeliveryMoney } from './temporal-pve-delivery-money';
import { readLatestPveOrderEvidence, readPveOrderRow, type PveOrderEvidenceTx } from './temporal-pve-order-repository';
import { captureCurrentMoneySnapshot } from './temporal-money-snapshot-capture';
import type { MoneySnapshotTx } from './temporal-money-snapshot-repository';
import type { CurrentDocumentFxTx } from './temporal-current-document-fx';

/** Only the successful internal delivery transition calls this in its transaction.
 * Missing order evidence stays N/D; a genuine snapshot persistence failure rolls back. */
export async function captureConfirmedPveDelivery(tx: PveOrderEvidenceTx & MoneySnapshotTx & CurrentDocumentFxTx, input: {
  tenantId: string; orderId: string; effectiveAt: Date;
}) {
  const { tenantId, orderId, effectiveAt } = input;
  const latest = await readLatestPveOrderEvidence(tx, tenantId, orderId);
  if (!latest) return null;
  const confirmed = await readPveOrderRow(tx, tenantId, orderId);
  if (!confirmed) return null;
  const evidence = projectConfirmedPveDeliveryMoney({ tenantId, orderId, latest, confirmed,
    internalDeliveryClaimed: true, effectiveAt, capturedAt: new Date() });
  return evidence ? captureCurrentMoneySnapshot(tx, evidence) : null;
}
