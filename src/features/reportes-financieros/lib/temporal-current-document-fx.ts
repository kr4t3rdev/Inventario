import type { Prisma } from '@/generated/prisma/client';
import type { OriginalSnapshotInput } from './temporal-original-snapshot';
import type { DocumentaryRateRecord } from './temporal-document-rate-record';

export type CurrentDocumentFxTx = Pick<Prisma.TransactionClient, 'tenantAccountingPolicy' | 'tasaCambio'>;
const noRate = (functionalCurrency: string | null) => ({ functionalCurrency, rate: null });
const canonical = (value: string | null) => Boolean(value && value.trim() === value);
const availableAt = (date: Date, boundary: Date) => Number.isFinite(date.getTime()) && date <= boundary;

/** Called at fresh confirmation in the writer transaction. Captures the
 * direct rate actually selected for the analytical document; this is not
 * a historical reconstruction, nor the legal ledger's applied FX rate.
 */
export async function resolveCurrentDocumentMoneyFx(tx: CurrentDocumentFxTx, input: OriginalSnapshotInput) {
  if (input.source !== 'WRITER_DOCUMENT_SNAPSHOT_V1') throw new Error('CAPTURA_DOCUMENTAL_NO_CONTEMPORANEA');
  const boundary = input.documentEffectiveAt;
  const policy = await tx.tenantAccountingPolicy.findUnique({
    where: { tenantId: input.tenantId },
    select: { functionalCurrencyCode: true, createdAt: true, updatedAt: true },
  });
  if (!policy || !canonical(policy.functionalCurrencyCode) || !availableAt(policy.createdAt, boundary)
    || !availableAt(policy.updatedAt, boundary)) return noRate(null);
  const functionalCurrency = policy.functionalCurrencyCode;
  const originalCurrency = input.currency;
  if (!originalCurrency || !canonical(originalCurrency) || originalCurrency === functionalCurrency) {
    return noRate(functionalCurrency);
  }
  const row = await tx.tasaCambio.findFirst({
    where: { monedaOrigenId: originalCurrency, monedaDestino: functionalCurrency,
      fechaVigencia: { lte: boundary }, createdAt: { lte: boundary }, updatedAt: { lte: boundary } },
    orderBy: [{ fechaVigencia: 'desc' }, { createdAt: 'desc' }, { tasaId: 'desc' }],
    select: { tasaId: true, monedaOrigenId: true, monedaDestino: true, tasa: true,
      fechaVigencia: true, createdAt: true, updatedAt: true },
  });
  if (!row || !canonical(row.tasaId) || row.monedaOrigenId !== originalCurrency || row.monedaDestino !== functionalCurrency
    || !availableAt(row.fechaVigencia, boundary) || !availableAt(row.createdAt, boundary)
    || !availableAt(row.updatedAt, boundary)) return noRate(functionalCurrency);

  const rate: DocumentaryRateRecord = {
    source: 'DOCUMENTARY_FX_SNAPSHOT_V1', documentKind: input.kind, documentId: input.id,
    originalCurrency, functionalCurrency, rateDecimal: row.tasa.toFixed(),
    rateEffectiveAt: row.fechaVigencia,
    rateRecordedAt: row.updatedAt > row.createdAt ? row.updatedAt : row.createdAt,
    capturedAt: input.capturedAt, rateSourceRef: row.tasaId,
  };
  return { functionalCurrency, rate };
}
