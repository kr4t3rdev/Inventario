import { buildPveOrderMoneyEvidence, type PveDocumentedMoney, type PveOrderRow } from './temporal-pve-order-money';
import { revisePveOrderMoneyEvidence } from './temporal-pve-order-revision';
import { appendPveOrderEvidence, readLatestPveOrderEvidence, readPveOrderRow, type PveOrderEvidenceTx } from './temporal-pve-order-repository';

/** Direct, fresh order writer only; no SALE, FX or historical backfill. */
export async function captureNewPveOrderMoney(tx: PveOrderEvidenceTx, input: {
  tenantId: string; orderId: string; documented: PveDocumentedMoney;
}) {
  const document = await readPveOrderRow(tx, input.tenantId, input.orderId);
  if (!document) return null;
  const evidence = buildPveOrderMoneyEvidence({ ...input, document, recordedAt: document.createdAt,
    capturedAt: new Date(), source: 'PVE_DIRECT_ORDER_CREATE_V1' });
  return evidence ? appendPveOrderEvidence(tx, evidence) : null;
}

/** Called only after successful pending-order discount CAS in the same transaction. */
export async function capturePveOrderDiscountEdit(tx: PveOrderEvidenceTx, input: {
  tenantId: string; orderId: string; before: PveOrderRow | null;
}) {
  const { tenantId, orderId, before } = input;
  if (!before) return null;
  const previous = await readLatestPveOrderEvidence(tx, tenantId, orderId);
  if (!previous) return null;
  const after = await readPveOrderRow(tx, tenantId, orderId);
  if (!after) return null;
  const evidence = revisePveOrderMoneyEvidence({ tenantId, orderId, before, after, previous,
    recordedAt: after.updatedAt, capturedAt: new Date() });
  return evidence ? appendPveOrderEvidence(tx, evidence) : null;
}
