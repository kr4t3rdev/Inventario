import type { Prisma } from '@/generated/prisma/client';
import type { PveOrderMoneyEvidence } from './temporal-pve-order-money';
import type { StoredPveOrderEvidence } from './temporal-pve-order-revision';

export type PveOrderEvidenceTx = Pick<Prisma.TransactionClient, 'venta' | 'temporalOrderMoneyEvidence'>;

export async function readPveOrderRow(tx: PveOrderEvidenceTx, tenantId: string, orderId: string) {
  return tx.venta.findFirst({
    where: { tenantId, ventaId: orderId },
    select: {
      tenantId: true, ventaId: true, estado: true, deletedAt: true, ventaPadreId: true,
      createdAt: true, updatedAt: true, costoVentaFecha: true, total: true, descuento: true,
      items: { select: { id: true, productoId: true, cantidad: true, precioUnitario: true, total: true } },
    },
  });
}

/** No fallback to earlier revisions, currency defaults, current catalog or payment. */
export async function readLatestPveOrderEvidence(tx: PveOrderEvidenceTx, tenantId: string, orderId: string): Promise<StoredPveOrderEvidence | null> {
  const row = await tx.temporalOrderMoneyEvidence.findFirst({ where: { tenantId, orderId }, orderBy: { revision: 'desc' } });
  if (!row || row.tenantId !== tenantId || row.orderId !== orderId || row.contractVersion !== 1
    || row.originalCurrency !== 'CUP' || row.originalScale !== 2 || row.taxMinor.toFixed() !== '0'
    || (row.source !== 'PVE_DIRECT_ORDER_CREATE_V1' && row.source !== 'PVE_DIRECT_ORDER_DISCOUNT_EDIT_V1')) return null;
  return {
    ...row, contractVersion: 1, originalCurrency: 'CUP', originalScale: 2, source: row.source, taxMinor: '0',
    totalMinor: row.totalMinor.toFixed(), merchandiseSubtotalMinor: row.merchandiseSubtotalMinor.toFixed(),
    combinedDiscountMinor: row.combinedDiscountMinor.toFixed(), transportMinor: row.transportMinor.toFixed(),
  };
}

/** Only already-attested writer evidence is provided by the ordinary transaction.
 * A conflict or genuine persistence failure must abort, not be hidden. */
export async function appendPveOrderEvidence(tx: PveOrderEvidenceTx, evidence: PveOrderMoneyEvidence) {
  const data: Prisma.TemporalOrderMoneyEvidenceCreateManyInput = evidence;
  const inserted = await tx.temporalOrderMoneyEvidence.createMany({ data, skipDuplicates: true });
  const existing = await tx.temporalOrderMoneyEvidence.findFirst({
    where: { tenantId: evidence.tenantId, orderId: evidence.orderId, revision: evidence.revision },
    select: { evidenceId: true, evidenceFingerprint: true },
  });
  if (!existing || existing.evidenceFingerprint !== evidence.evidenceFingerprint) throw new Error('EVIDENCIA_PEDIDO_EN_CONFLICTO');
  return { status: inserted.count === 1 ? 'CREATED' as const : 'REPLAY' as const, evidenceId: existing.evidenceId };
}
