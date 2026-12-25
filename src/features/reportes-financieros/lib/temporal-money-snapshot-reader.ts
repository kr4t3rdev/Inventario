import type { Prisma, TemporalDocumentMoneySnapshot } from '@/generated/prisma/client';
import type { TemporalProductFact } from './temporal-product-facts';
import { verifyMoneySnapshotFingerprint } from './temporal-money-snapshot-fingerprint';
import { valueDocumentaryAmount, type DocumentaryRateEvidence } from './temporal-document-fx';
import type { EvidenceState, HistoricalEvidenceFact } from './temporal-historical-evidence-diagnostic';

export type MoneySnapshotReaderTx = Pick<Prisma.TransactionClient, 'temporalDocumentMoneySnapshot'>;
type Row = TemporalDocumentMoneySnapshot;
const key = (kind: string, id: string) => kind + ':' + id;
const evidenceState = (status: string): EvidenceState => status === 'ACCREDITED' || status === 'CONFLICT' ? status : 'NOT_AVAILABLE';
type States = Pick<HistoricalEvidenceFact, 'original' | 'components' | 'functional'>;
function exactText(value: { toFixed(): string } | string | null) {
  return value === null ? null : typeof value === 'string' ? value : value.toFixed();
}

function unresolved(fact: TemporalProductFact, status: 'MISSING' | 'UNRESOLVED', snapshotId: string | null, reason: string) {
  const state: EvidenceState = status === 'MISSING' ? 'NOT_AVAILABLE' : 'CONFLICT';
  const states: States = { original: state, functional: state, components: fact.kind === 'RETURN' ? 'NOT_APPLICABLE' : state };
  return {
    kind: fact.kind, id: fact.id, snapshotId, status, reason,
    original: { currency: null, scale: null, amountMinor: null },
    functional: { currency: null, scale: null, valueMinor: null, reason },
    components: null, states,
  };
}
function documentaryRate(row: Row, kind: TemporalProductFact['kind']): DocumentaryRateEvidence | null {
  const rateNumerator = exactText(row.rateNumerator);
  const rateDenominator = exactText(row.rateDenominator);
  if (row.fxBasis !== 'DOCUMENTARY_RATE' || !row.rateSourceRef || !rateNumerator || !rateDenominator
    || !row.originalCurrency || !row.functionalCurrency || !row.rateRecordedAt
    || row.rateRecordedAt > row.documentEffectiveAt) return null;
  return {
    provenance: 'VERIFIED_DOCUMENTARY_HISTORICAL', documentKind: kind, documentId: row.documentId,
    originalCurrency: row.originalCurrency, functionalCurrency: row.functionalCurrency,
    rateNumerator, rateDenominator, rateEffectiveAt: row.rateEffectiveAt, evidenceRef: row.rateSourceRef,
  };
}

function projectRow(tenantId: string, fact: TemporalProductFact, row: Row | undefined) {
  if (!row) return unresolved(fact, 'MISSING', null, 'NO_DOCUMENTARY_MONEY_SNAPSHOT');
  if (row.tenantId !== tenantId || row.kind !== fact.kind || row.documentId !== fact.id || row.saleId !== fact.saleId
    || row.documentEffectiveAt.getTime() !== fact.at.getTime() || row.capturedAt < fact.at
    || row.contractVersion !== 1 || !verifyMoneySnapshotFingerprint(row)) {
    return unresolved(fact, 'UNRESOLVED', row.snapshotId, 'SNAPSHOT_IDENTITY_OR_EVIDENCE_MISMATCH');
  }
  const originalAvailable = row.originalStatus === 'ACCREDITED';
  const original = originalAvailable
    ? { currency: row.originalCurrency, scale: row.originalScale, amountMinor: exactText(row.totalMinor) }
    : { currency: null, scale: null, amountMinor: null };
  const value = row.fxStatus === 'ACCREDITED' && row.functionalScale === 4
    ? valueDocumentaryAmount({
      kind: fact.kind, id: fact.id, amountMinor: original.amountMinor, originalCurrency: original.currency,
      originalMinorScale: original.scale, functionalCurrency: row.functionalCurrency, functionalMinorScale: row.functionalScale,
      documentEffectiveAt: fact.at, evidence: documentaryRate(row, fact.kind),
    }) : null;
  const components = fact.kind === 'SALE' && originalAvailable && row.componentsStatus === 'ACCREDITED'
    ? { merchandiseSubtotalMinor: exactText(row.merchandiseSubtotalMinor), merchandiseNetMinor: exactText(row.merchandiseNetMinor),
      combinedDiscountMinor: exactText(row.combinedDiscountMinor), taxMinor: exactText(row.taxMinor),
      transportMinor: exactText(row.transportMinor), otherNetMinor: exactText(row.otherNetMinor) } : null;

  const states: States = {
    original: evidenceState(row.originalStatus),
    components: fact.kind === 'RETURN' ? 'NOT_APPLICABLE' : evidenceState(row.componentsStatus),
    functional: value?.status === 'VALUED' ? 'ACCREDITED'
      : row.fxStatus === 'ACCREDITED' ? 'CONFLICT' : evidenceState(row.fxStatus),
  };
  return {
    kind: fact.kind, id: fact.id, snapshotId: row.snapshotId,
    status: originalAvailable ? 'AVAILABLE' as const : 'UNRESOLVED' as const, reason: row.originalReason,
    original, functional: { currency: row.functionalCurrency, scale: row.functionalScale,
      valueMinor: value?.valueMinor ?? null, reason: value?.reason ?? row.fxReason },
    components, states,
  };
}

/** Read latest evidence only for already-selected civil documents in the
 * caller's snapshot. A failed latest revision is not silently replaced
 * with older evidence; absence is kept distinct from contradiction.
 */
export async function readSelectedMoneySnapshots(tx: MoneySnapshotReaderTx, tenantId: string, selected: readonly TemporalProductFact[]) {
  const identities = new Set<string>();
  for (const fact of selected) {
    const id = key(fact.kind, fact.id);
    if (identities.has(id)) throw new RangeError('Documento monetario duplicado');
    identities.add(id);
  }
  const where = (['SALE', 'RETURN'] as const).flatMap(kind => {
    const ids = selected.filter(fact => fact.kind === kind).map(fact => fact.id);
    return ids.length ? [{ kind, documentId: { in: ids } }] : [];
  });
  const latest = new Map<string, Row>();
  if (where.length) {
    const rows = await tx.temporalDocumentMoneySnapshot.findMany({
      where: { tenantId, OR: where }, orderBy: { revision: 'desc' },
    });
    for (const row of rows) {
      const id = key(row.kind, row.documentId);
      if (identities.has(id) && !latest.has(id)) latest.set(id, row);
    }
  }
  return { documents: selected.map(fact => projectRow(tenantId, fact, latest.get(key(fact.kind, fact.id)))) };
}
