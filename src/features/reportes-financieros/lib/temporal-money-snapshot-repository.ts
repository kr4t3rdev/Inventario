import type { Prisma } from '@/generated/prisma/client';
import { buildDocumentaryOriginalSnapshot, type OriginalSnapshotInput } from './temporal-original-snapshot';
import { buildMoneySnapshotPayload } from './temporal-money-snapshot-payload';
import type { DocumentaryRateRecord } from './temporal-document-rate-record';

export type MoneySnapshotTx = Pick<Prisma.TransactionClient, 'venta' | 'devolucionVenta' | 'temporalDocumentMoneySnapshot'>;

function requireMatchingDocument(condition: boolean): asserts condition {
  if (!condition) throw new Error('DOCUMENTO_MONETARIO_NO_COINCIDE');
}

/** Internal fresh-confirmation writer only. Caller controls the ordinary
 * authorized transaction. No API to write historical revisions/backfill.
 * Missing FX is a valid N/D payload, not a persistence failure.
 */
export async function appendCurrentMoneySnapshot(
  tx: MoneySnapshotTx, input: OriginalSnapshotInput,
  functionalCurrency: string | null, rate: DocumentaryRateRecord | null,
) {
  if (input.source !== 'WRITER_DOCUMENT_SNAPSHOT_V1') throw new Error('CAPTURA_DOCUMENTAL_NO_CONTEMPORANEA');
  const snapshot = buildDocumentaryOriginalSnapshot(input);
  const data = buildMoneySnapshotPayload(snapshot, functionalCurrency, rate) satisfies Prisma.TemporalDocumentMoneySnapshotCreateManyInput;
  const { tenantId, kind, documentId, saleId, documentEffectiveAt } = data;
  const matchesTotal = (total: number | null) => data.originalStatus !== 'ACCREDITED'
    || (Number.isSafeInteger(total) && String(total) === data.totalMinor);

  if (kind === 'SALE') {
    const row = await tx.venta.findFirst({
      where: { tenantId, ventaId: documentId },
      select: { ventaId: true, costoVentaFecha: true, total: true, estado: true, deletedAt: true, ventaPadreId: true },
    });
    requireMatchingDocument(Boolean(row && row.ventaId === saleId && row.deletedAt === null && row.ventaPadreId === null
      && (row.estado === 'ENTREGADA' || row.estado === 'FACTURADA')
      && row.costoVentaFecha?.getTime() === documentEffectiveAt.getTime() && matchesTotal(row.total)));
  } else {
    const row = await tx.devolucionVenta.findFirst({
      where: { tenantId, devolucionId: documentId },
      select: { devolucionId: true, ventaId: true, createdAt: true, total: true, moneda: true, estado: true },
    });
    requireMatchingDocument(Boolean(row && row.devolucionId === documentId && row.ventaId === saleId && row.estado === 'REGISTRADA'
      && row.createdAt.getTime() === documentEffectiveAt.getTime() && matchesTotal(row.total)
      && (data.originalStatus !== 'ACCREDITED' || data.originalScale === 2 && data.originalCurrency === row.moneda)));
  }

  // ON CONFLICT DO NOTHING keeps the transaction usable for an exact
  // idempotent replay. A conflicting revision is never updated or hidden.
  const inserted = await tx.temporalDocumentMoneySnapshot.createMany({ data, skipDuplicates: true });
  const stored = await tx.temporalDocumentMoneySnapshot.findFirst({
    where: { tenantId, kind, documentId, revision: 1 },
    select: { snapshotId: true, evidenceFingerprint: true },
  });
  if (!stored || stored.evidenceFingerprint !== data.evidenceFingerprint) {
    throw new Error('EVIDENCIA_DOCUMENTAL_EN_CONFLICTO');
  }
  return { status: inserted.count === 1 ? 'CREATED' as const : 'REPLAY' as const, snapshotId: stored.snapshotId };
}
