import { buildTemporalCivilWindow } from './temporal-civil-window';
import { buildTemporalCalendarReport, type TemporalCalendarRange } from './temporal-calendar-report';
import type { readTemporalProductFacts } from './temporal-product-reader';

type ProductReadResult = Awaited<ReturnType<typeof readTemporalProductFacts>>;

/**
 * Composes separate documentary occurrence calendars from a read-only result.
 * The reader guarantees one fact per document; its candidate envelope is
 * broader than the civil period and diagnostic dates may remain unresolved.
 * Neither calendar represents revenue, quantities or opening evidence.
 */
export function assembleCivilProductReport(
  source: ProductReadResult,
  range: Readonly<TemporalCalendarRange>,
) {
  const window = buildTemporalCivilWindow(range);
  const civilFacts = source.facts.filter(({ at }) => window.containsInstant(at));
  const occurrences = (kind: 'SALE' | 'RETURN') => civilFacts
    .filter((fact) => fact.kind === kind).map(({ at }) => at);

  return {
    saleDocuments: buildTemporalCalendarReport(occurrences('SALE'), range),
    returnDocuments: buildTemporalCalendarReport(occurrences('RETURN'), range),
    diagnostics: {
      undatedSaleDocumentsTenantWide: source.undatedSaleDocumentsTenantWide,
      unresolvedCandidateFacts: {
        scope: 'QUERY_ENVELOPE_NOT_CIVIL_PERIOD' as const,
        facts: source.unresolved,
      },
    },
  };
}
