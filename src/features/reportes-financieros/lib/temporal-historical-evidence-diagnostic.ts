import type { TemporalProductFact } from './temporal-product-facts';

export type EvidenceState = 'ACCREDITED' | 'NOT_AVAILABLE' | 'CONFLICT';
export type ComponentEvidenceState = EvidenceState | 'NOT_APPLICABLE';
export interface HistoricalEvidenceFact {
  kind: 'SALE' | 'RETURN';
  id: string;
  source: 'SNAPSHOT' | 'LEGACY_RETURN_EXPLICIT' | 'UNRESOLVED';
  original: EvidenceState;
  components: ComponentEvidenceState;
  functional: EvidenceState;
}
export interface DiagnosticCounts {
  undatedSaleDocumentsTenantWide: number;
  unresolvedEnvelopeFacts: number;
}
const key = (kind: string, id: string) => kind + ':' + id;
const counts = () => ({ ACCREDITED: 0, NOT_AVAILABLE: 0, CONFLICT: 0 });
const componentCounts = () => ({ ...counts(), NOT_APPLICABLE: 0 });

/** Read-only aggregate evidence diagnosis of already-selected documents.
 * States are provided by the verified reader/explicit legacy projection;
 * no historical reconstruction, per-document identities or date inference.
 */
export function summarizeHistoricalMoneyEvidence(
  selected: readonly TemporalProductFact[], evidence: readonly HistoricalEvidenceFact[], diagnostics: DiagnosticCounts,
) {
  for (const count of [diagnostics.undatedSaleDocumentsTenantWide, diagnostics.unresolvedEnvelopeFacts]) {
    if (!Number.isSafeInteger(count) || count < 0) throw new RangeError('Conteo diagnóstico inválido');
  }
  const identities = new Set(selected.map(({ kind, id }) => key(kind, id)));
  if (identities.size !== selected.length) throw new RangeError('Documento diagnóstico duplicado');
  const byDocument = new Map<string, HistoricalEvidenceFact>();
  for (const entry of evidence) {
    const identity = key(entry.kind, entry.id);
    if (!identities.has(identity)) continue;
    if (byDocument.has(identity)) throw new RangeError('Evidencia diagnóstico duplicada');
    byDocument.set(identity, entry);
  }

  const byKind = (['SALE', 'RETURN'] as const).map(kind => {
    const original = counts(), components = componentCounts(), functional = counts();
    const sources = { SNAPSHOT: 0, LEGACY_RETURN_EXPLICIT: 0, UNRESOLVED: 0 };
    let selectedDocuments = 0;
    for (const fact of selected) {
      if (fact.kind !== kind) continue;
      selectedDocuments++;
      const entry = byDocument.get(key(kind, fact.id));
      original[entry?.original ?? 'NOT_AVAILABLE']++;
      functional[entry?.functional ?? 'NOT_AVAILABLE']++;
      components[kind === 'RETURN' ? 'NOT_APPLICABLE' : entry?.components ?? 'NOT_AVAILABLE']++;
      sources[entry?.source ?? 'UNRESOLVED']++;
    }
    return { kind, selectedDocuments, original, components, functional, sources };
  });
  return {
    scope: 'SELECTED_DOCUMENTS_ONLY' as const, periodCoverage: 'NOT_CERTIFIED' as const, byKind,
    undatedSales: { scope: 'TENANT_WIDE_NOT_CIVIL_PERIOD' as const, count: diagnostics.undatedSaleDocumentsTenantWide },
    unresolvedCandidates: { scope: 'QUERY_ENVELOPE_NOT_CIVIL_PERIOD' as const, count: diagnostics.unresolvedEnvelopeFacts },
  };
}
