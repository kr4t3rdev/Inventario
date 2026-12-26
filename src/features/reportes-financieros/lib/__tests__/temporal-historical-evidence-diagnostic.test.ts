import { describe, expect, it } from 'vitest';
import { summarizeHistoricalMoneyEvidence, type HistoricalEvidenceFact } from '../temporal-historical-evidence-diagnostic';
import type { TemporalProductFact } from '../temporal-product-facts';

const fact = (kind: 'SALE' | 'RETURN', id: string): TemporalProductFact => ({
  kind, id, saleId: kind === 'SALE' ? id : 'old', at: new Date('2026-12-01T12:00Z'),
  dateSource: kind === 'SALE' ? 'costoVentaFecha' : 'createdAt', salePointOfSaleId: 'pv',
});
const evidence = (kind: 'SALE' | 'RETURN', id: string, patch: Partial<HistoricalEvidenceFact> = {}): HistoricalEvidenceFact => ({
  kind, id, source: 'SNAPSHOT', original: 'ACCREDITED',
  components: kind === 'SALE' ? 'ACCREDITED' : 'NOT_APPLICABLE', functional: 'ACCREDITED', ...patch,
});
const diagnostics = { undatedSaleDocumentsTenantWide: 7, unresolvedEnvelopeFacts: 2 };

describe('summarizeHistoricalMoneyEvidence', () => {
  it('counts evidence per document/kind/metric without exposing IDs or assigning unknown dates to selected period', () => {
    const result = summarizeHistoricalMoneyEvidence([fact('SALE', 'private-s1'), fact('SALE', 'private-s2'), fact('RETURN', 'private-r')], [
      evidence('SALE', 'private-s1', { functional: 'NOT_AVAILABLE' }),
      evidence('SALE', 'private-s2', { original: 'CONFLICT', components: 'CONFLICT', functional: 'NOT_AVAILABLE' }),
      evidence('RETURN', 'private-r', { source: 'LEGACY_RETURN_EXPLICIT', functional: 'NOT_AVAILABLE' }),
    ], diagnostics);
    expect(result.scope).toBe('SELECTED_DOCUMENTS_ONLY');
    expect(result.periodCoverage).toBe('NOT_CERTIFIED');
    expect(result.byKind[0]).toMatchObject({ kind: 'SALE', selectedDocuments: 2,
      original: { ACCREDITED: 1, NOT_AVAILABLE: 0, CONFLICT: 1 },
      components: { ACCREDITED: 1, CONFLICT: 1, NOT_APPLICABLE: 0 },
      functional: { ACCREDITED: 0, NOT_AVAILABLE: 2, CONFLICT: 0 },
    });
    expect(result.byKind[1]).toMatchObject({ kind: 'RETURN', selectedDocuments: 1, sources: { LEGACY_RETURN_EXPLICIT: 1 },
      original: { ACCREDITED: 1 }, components: { NOT_APPLICABLE: 1 }, functional: { NOT_AVAILABLE: 1 } });
    expect(result.undatedSales).toEqual({ scope: 'TENANT_WIDE_NOT_CIVIL_PERIOD', count: 7 });
    expect(result.unresolvedCandidates).toEqual({ scope: 'QUERY_ENVELOPE_NOT_CIVIL_PERIOD', count: 2 });
    expect(JSON.stringify(result)).not.toContain('private-');
  });
  it('treats absent source as unknown, not accredited, ignores outside period evidence', () => {
    const result = summarizeHistoricalMoneyEvidence([fact('SALE', 's'), fact('RETURN', 'r')],
      [evidence('SALE', 'outside')], { undatedSaleDocumentsTenantWide: 0, unresolvedEnvelopeFacts: 0 });
    expect(result.byKind[0]).toMatchObject({ original: { NOT_AVAILABLE: 1 }, sources: { UNRESOLVED: 1 } });
    expect(result.byKind[1]).toMatchObject({ components: { NOT_APPLICABLE: 1 }, functional: { NOT_AVAILABLE: 1 } });
  });
  it('retains separate counts for empty selected scope even if historical undated documents exist', () => {
    const result = summarizeHistoricalMoneyEvidence([], [], diagnostics);
    expect(result.byKind.map(({ selectedDocuments }) => selectedDocuments)).toEqual([0, 0]);
    expect(result.undatedSales.count).toBe(7);
  });
  it('rejects duplicates or invalid diagnostic counts instead of double-certifying', () => {
    expect(() => summarizeHistoricalMoneyEvidence([fact('SALE', 's'), fact('SALE', 's')], [], diagnostics)).toThrow(RangeError);
    expect(() => summarizeHistoricalMoneyEvidence([fact('SALE', 's')], [evidence('SALE', 's'), evidence('SALE', 's')], diagnostics)).toThrow(RangeError);
    expect(() => summarizeHistoricalMoneyEvidence([], [], { ...diagnostics, unresolvedEnvelopeFacts: -1 })).toThrow(RangeError);
  });
});
