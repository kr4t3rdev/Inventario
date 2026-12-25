import { hashPveOrderLines, hashPveOrderMoneyEvidence, type PveOrderMoneyEvidence, type PveOrderRow } from './temporal-pve-order-money';

export type StoredPveOrderEvidence = PveOrderMoneyEvidence & { evidenceId: string };
const canonical = (v: string) => v.length > 0 && v.trim() === v;
const minor = (v: string) => /^(0|[1-9]\d{0,9})$/.test(v) && BigInt(v) <= BigInt(2147483647);
const validDate = (d: Date) => Number.isFinite(d.getTime());
const validRow = (row: PveOrderRow, tenantId: string, orderId: string, state: 'PEDIDO' | 'ENTREGADA') =>
  row.tenantId === tenantId && row.ventaId === orderId && row.estado === state && row.deletedAt === null
  && row.ventaPadreId === null && validDate(row.createdAt);

/** Validates already persisted evidence against actual matching document; no guessing missing fields. */
export function matchesPveOrderEvidence(e: StoredPveOrderEvidence, row: PveOrderRow, state: 'PEDIDO' | 'ENTREGADA'): boolean {
  if (!canonical(e.evidenceId) || !canonical(e.tenantId) || !canonical(e.orderId) || !validRow(row, e.tenantId, e.orderId, state)
    || e.contractVersion !== 1 || e.originalCurrency !== 'CUP' || e.originalScale !== 2 || e.taxMinor !== '0'
    || !validDate(e.sourceRecordedAt) || !validDate(e.capturedAt) || e.sourceRecordedAt < row.createdAt || e.capturedAt < e.sourceRecordedAt
    || !Number.isSafeInteger(e.revision) || e.revision < 1 || e.revision > 2147483647) return false;
  if (e.revision === 1) {
    if (e.source !== 'PVE_DIRECT_ORDER_CREATE_V1' || e.supersedesId !== null || e.supersedesRevision !== null
      || e.supersedesRecordedAt !== null || e.sourceRecordedAt.getTime() !== row.createdAt.getTime()) return false;
  } else if (e.source !== 'PVE_DIRECT_ORDER_DISCOUNT_EDIT_V1' || !e.supersedesId || !canonical(e.supersedesId)
    || e.supersedesRevision !== e.revision - 1 || !e.supersedesRecordedAt || !validDate(e.supersedesRecordedAt)
    || e.supersedesRecordedAt > e.sourceRecordedAt) return false;
  const lines = hashPveOrderLines(row.items);
  if (!lines || lines.hash !== e.lineFingerprint || lines.subtotal !== e.merchandiseSubtotalMinor
    || !minor(e.totalMinor) || !minor(e.combinedDiscountMinor) || !minor(e.transportMinor)
    || String(row.total) !== e.totalMinor || String(row.descuento) !== e.combinedDiscountMinor) return false;
  if (BigInt(e.combinedDiscountMinor) > BigInt(e.merchandiseSubtotalMinor)
    || BigInt(e.merchandiseSubtotalMinor) - BigInt(e.combinedDiscountMinor) + BigInt(e.transportMinor) !== BigInt(e.totalMinor)) return false;
  return hashPveOrderMoneyEvidence(e) === e.evidenceFingerprint;
}

/** The caller supplies the actual pre/post rows around a successful discount edit.
 * Missing prior evidence stays N/D; no reconstruction from total/discount. */
export function revisePveOrderMoneyEvidence(input: {
  tenantId: string; orderId: string; before: PveOrderRow; after: PveOrderRow; previous: StoredPveOrderEvidence | null;
  recordedAt: Date; capturedAt: Date;
}): PveOrderMoneyEvidence | null {
  const { tenantId, orderId, before, after, previous, recordedAt, capturedAt } = input;
  if (!previous || previous.tenantId !== tenantId || previous.orderId !== orderId || !matchesPveOrderEvidence(previous, before, 'PEDIDO')
    || !validRow(after, tenantId, orderId, 'PEDIDO') || after.createdAt.getTime() !== before.createdAt.getTime()
    || !validDate(recordedAt) || !validDate(capturedAt) || recordedAt < previous.capturedAt || capturedAt < recordedAt
    || before.descuento === after.descuento || previous.revision === 2147483647) return null;
  const lines = hashPveOrderLines(after.items);
  const discount = String(after.descuento), total = String(after.total);
  if (!lines || lines.hash !== previous.lineFingerprint || !minor(discount) || !minor(total)
    || BigInt(discount) > BigInt(previous.merchandiseSubtotalMinor)
    || BigInt(previous.merchandiseSubtotalMinor) - BigInt(discount) + BigInt(previous.transportMinor) !== BigInt(total)) return null;
  const evidence: Omit<PveOrderMoneyEvidence, 'evidenceFingerprint'> = {
    tenantId, orderId, contractVersion: 1, revision: previous.revision + 1, source: 'PVE_DIRECT_ORDER_DISCOUNT_EDIT_V1',
    sourceRecordedAt: recordedAt, capturedAt, originalCurrency: previous.originalCurrency, originalScale: previous.originalScale,
    totalMinor: total, merchandiseSubtotalMinor: previous.merchandiseSubtotalMinor, combinedDiscountMinor: discount,
    taxMinor: previous.taxMinor, transportMinor: previous.transportMinor, lineFingerprint: previous.lineFingerprint,
    supersedesId: previous.evidenceId, supersedesRevision: previous.revision, supersedesRecordedAt: previous.sourceRecordedAt,
  };
  return { ...evidence, evidenceFingerprint: hashPveOrderMoneyEvidence(evidence) };
}
