import type { TemporalProductFact } from './temporal-product-facts';
import type { readSelectedMoneySnapshots } from './temporal-money-snapshot-reader';
import type { readReturnDocumentaryAmounts } from './temporal-return-amount-reader';
import { summarizeScaledOriginalAmounts, type ScaledOriginalFact } from './temporal-scaled-original-amounts';
import { summarizeFunctionalDocumentAmounts, type FunctionalDocumentFact } from './temporal-functional-amounts';
import { summarizeHistoricalMoneyEvidence, type DiagnosticCounts, type HistoricalEvidenceFact } from './temporal-historical-evidence-diagnostic';

type Read = Awaited<ReturnType<typeof readSelectedMoneySnapshots>>;
type Legacy = Awaited<ReturnType<typeof readReturnDocumentaryAmounts>>;
const key = (kind: string, id: string) => kind + ':' + id;

export function assembleAccreditedMoneyReport(selected: readonly TemporalProductFact[], snapshots: Read, legacyReturns: Legacy, diagnostics?: DiagnosticCounts) {
  const selectedIds = new Set(selected.map(({ kind, id }) => key(kind, id)));
  if (selectedIds.size !== selected.length) throw new RangeError('Documento monetario duplicado');
  const byDocument = new Map<string, Read['documents'][number]>();
  for (const document of snapshots.documents) {
    const id = key(document.kind, document.id);
    if (!selectedIds.has(id)) continue;
    if (byDocument.has(id)) throw new RangeError('Snapshot monetario duplicado');
    byDocument.set(id, document);
  }
  const legacyById = new Map<string, Legacy['amounts'][number]>();
  for (const amount of legacyReturns.amounts) {
    if (amount.kind !== 'RETURN' || !selectedIds.has(key('RETURN', amount.id))) continue;
    if (legacyById.has(amount.id)) throw new RangeError('Devolución monetaria duplicada');
    legacyById.set(amount.id, amount);
  }

  const originals: ScaledOriginalFact[] = [];
  const functionalFacts: FunctionalDocumentFact[] = [];
  const historicalEvidence: HistoricalEvidenceFact[] = [];
  const unresolvedSaleSources: Array<{ id: string; reason: string }> = [];
  const unresolvedReturnSources: Array<{ id: string; reason: string }> = [];
  const componentDocuments: Array<{
    id: string; currency: string | null; scale: number | null; components: Read['documents'][number]['components'];
  }> = [];
  for (const { kind, id } of selected) {
    const identity = { kind, id };
    const snapshot = byDocument.get(key(kind, id));
    // Only the pre-existing explicit DevolucionVenta original amount is
    // accredited without a snapshot; never bypass its latest conflict.
    const legacy = kind === 'RETURN' && (!snapshot || snapshot.status === 'MISSING') ? legacyById.get(id) : undefined;
    const original = legacy
      ? { currency: legacy.currency, scale: 2, amountMinor: legacy.amountMinor }
      : snapshot?.original ?? { currency: null, scale: null, amountMinor: null };
    originals.push({ ...identity, ...original });
    const functional = snapshot && !legacy ? snapshot.functional : null;
    functionalFacts.push({ ...identity, currency: functional?.currency ?? null,
      scale: functional?.scale ?? null, valueMinor: functional?.valueMinor ?? null });

    if (snapshot && snapshot.status !== 'MISSING') {
      historicalEvidence.push({ ...identity, source: 'SNAPSHOT', ...snapshot.states });
    } else if (legacy && legacy.currency !== null && legacy.amountMinor !== null) {
      historicalEvidence.push({ ...identity, source: 'LEGACY_RETURN_EXPLICIT',
        original: 'ACCREDITED', components: 'NOT_APPLICABLE', functional: 'NOT_AVAILABLE' });
    }

    if (original.amountMinor === null || original.currency === null || original.scale === null) {
      const unresolved = kind === 'SALE' ? unresolvedSaleSources : unresolvedReturnSources;
      const legacyIssue = kind === 'RETURN' && (!snapshot || snapshot.status === 'MISSING')
        ? legacyReturns.unresolvedSources.find(item => item.id === id)?.reason : null;
      unresolved.push({ id, reason: legacyIssue ?? snapshot?.reason ?? 'MISSING_DOCUMENTARY_MONEY_EVIDENCE' });
    }
    if (kind === 'SALE') componentDocuments.push({ id, currency: original.currency, scale: original.scale,
      components: snapshot?.components ?? null });
  }

  return {
    scope: 'SELECTED_DOCUMENTS_ONLY' as const,
    periodCoverage: 'NOT_CERTIFIED' as const,
    ...summarizeScaledOriginalAmounts(originals),
    unresolvedSaleSources, unresolvedReturnSources, componentDocuments,
    historicalEvidence: diagnostics ? summarizeHistoricalMoneyEvidence(selected, historicalEvidence, diagnostics) : null,
    functional: { status: 'NOT_CERTIFIED' as const, amount: null, ...summarizeFunctionalDocumentAmounts(functionalFacts) },
  };
}
