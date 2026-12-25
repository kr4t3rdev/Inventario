import { createHash } from 'node:crypto';

type OrderSource = 'PVE_DIRECT_ORDER_CREATE_V1' | 'PVE_DIRECT_ORDER_DISCOUNT_EDIT_V1';
export interface PveOrderLine { id: string; productoId: string; cantidad: number; precioUnitario: number; total: number }
export interface PveOrderRow {
  tenantId: string; ventaId: string; estado: string; deletedAt: Date | null; ventaPadreId: string | null;
  createdAt: Date; total: number | null; descuento: number | null; items: readonly PveOrderLine[];
}
export interface PveDocumentedMoney {
  currency: string | null; scale: number | null; subtotalMinor: string | null; discountMinor: string | null;
  taxMinor: string | null; transportMinor: string | null; totalMinor: string | null;
}
export interface PveOrderMoneyEvidence {
  tenantId: string; orderId: string; contractVersion: 1; revision: number;
  source: OrderSource; sourceRecordedAt: Date; capturedAt: Date;
  originalCurrency: 'CUP'; originalScale: 2; totalMinor: string;
  merchandiseSubtotalMinor: string; combinedDiscountMinor: string; taxMinor: '0'; transportMinor: string;
  lineFingerprint: string; evidenceFingerprint: string;
  supersedesId: string | null; supersedesRevision: number | null; supersedesRecordedAt: Date | null;
}
const canonical = (v: string) => v.length > 0 && v.trim() === v;
const moneyInt = (v: number | null): v is number => v !== null && Number.isSafeInteger(v) && v >= 0 && v <= 2147483647;
const minor = (v: string | null): v is string => v !== null && /^(0|[1-9]\d{0,9})$/.test(v) && BigInt(v) <= BigInt(2147483647);
const instant = (d: Date) => Number.isFinite(d.getTime());
const sha = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex');

/** Persisted line totals are source facts, not recomputed from current catalog. */
export function hashPveOrderLines(lines: readonly PveOrderLine[]) {
  const seen = new Set<string>();
  if (!lines.length) return null;
  const facts = [...lines].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  let total = BigInt(0);
  for (const item of facts) {
    if (!canonical(item.id) || !canonical(item.productoId) || seen.has(item.id) || !moneyInt(item.cantidad)
      || item.cantidad <= 0 || !moneyInt(item.precioUnitario) || !moneyInt(item.total)) return null;
    seen.add(item.id); total += BigInt(item.total);
  }
  if (total > BigInt(2147483647)) return null;
  return { subtotal: total.toString(), hash: sha(facts.map(l => [l.id, l.productoId, l.cantidad, l.precioUnitario, l.total])) };
}

export function hashPveOrderMoneyEvidence(e: Omit<PveOrderMoneyEvidence, 'evidenceFingerprint'>): string {
  return sha([e.tenantId, e.orderId, e.contractVersion, e.revision, e.source,
    e.sourceRecordedAt.toISOString(), e.capturedAt.toISOString(), e.originalCurrency, e.originalScale,
    e.totalMinor, e.merchandiseSubtotalMinor, e.combinedDiscountMinor, e.taxMinor, e.transportMinor,
    e.lineFingerprint, e.supersedesId, e.supersedesRevision, e.supersedesRecordedAt?.toISOString() ?? null]);
}

/** Only direct new PVE writer contract is accredited here, not a sale or FX event. */
export function buildPveOrderMoneyEvidence(input: {
  tenantId: string; orderId: string; recordedAt: Date; capturedAt: Date;
  source: 'PVE_DIRECT_ORDER_CREATE_V1' | 'UNRESOLVED'; document: PveOrderRow; documented: PveDocumentedMoney | null;
}): PveOrderMoneyEvidence | null {
  const { tenantId, orderId, document, documented: d, recordedAt, capturedAt, source } = input;
  if (source !== 'PVE_DIRECT_ORDER_CREATE_V1' || !canonical(tenantId) || !canonical(orderId)
    || document.tenantId !== tenantId || document.ventaId !== orderId || document.estado !== 'PEDIDO'
    || document.deletedAt !== null || document.ventaPadreId !== null || !instant(document.createdAt)
    || !instant(recordedAt) || !instant(capturedAt) || document.createdAt.getTime() !== recordedAt.getTime()
    || capturedAt < recordedAt || !moneyInt(document.total) || !moneyInt(document.descuento)) return null;
  const lines = hashPveOrderLines(document.items);
  if (!d || !lines || d.currency !== 'CUP' || d.scale !== 2 || d.taxMinor !== '0'
    || !minor(d.subtotalMinor) || !minor(d.discountMinor) || !minor(d.transportMinor) || !minor(d.totalMinor)
    || d.subtotalMinor !== lines.subtotal || d.totalMinor !== String(document.total)
    || d.discountMinor !== String(document.descuento) || BigInt(d.discountMinor) > BigInt(d.subtotalMinor)
    || BigInt(d.subtotalMinor) - BigInt(d.discountMinor) + BigInt(d.transportMinor) !== BigInt(d.totalMinor)) return null;
  const evidence = { tenantId, orderId, contractVersion: 1 as const, revision: 1, source,
    sourceRecordedAt: recordedAt, capturedAt, originalCurrency: 'CUP' as const, originalScale: 2 as const,
    totalMinor: d.totalMinor, merchandiseSubtotalMinor: d.subtotalMinor, combinedDiscountMinor: d.discountMinor,
    taxMinor: '0' as const, transportMinor: d.transportMinor, lineFingerprint: lines.hash,
    supersedesId: null, supersedesRevision: null, supersedesRecordedAt: null };
  return { ...evidence, evidenceFingerprint: hashPveOrderMoneyEvidence(evidence) };
}
