import type { readSaleDocumentaryUnits } from './temporal-sale-unit-reader';
import type { readReturnDocumentaryUnits } from './temporal-return-unit-reader';
import { summarizeDocumentaryUnits } from './temporal-product-units';

type SaleRead = Awaited<ReturnType<typeof readSaleDocumentaryUnits>>;
type ReturnRead = Awaited<ReturnType<typeof readReturnDocumentaryUnits>>;

/** Selected document lines only; unresolved document-level sources can
 * contain any product, so never certify those quantities or synthesize a
 * line from the header. Completeness here does not certify civil-period
 * coverage (undated documents are diagnosed independently).
 */
export function assembleSelectedUnitReport(sales: SaleRead, returns: ReturnRead) {
  const summary = summarizeDocumentaryUnits([...sales.units, ...returns.units]);
  const missingSaleLines = sales.unresolvedSources.some(({ lineId }) => lineId === null);
  const missingReturnLines = returns.unresolvedSources.some(({ lineId }) => lineId === null);
  const groups = summary.groups.map((group) => ({
    ...group,
    soldUnits: missingSaleLines ? null : group.soldUnits,
    returnedUnits: missingReturnLines ? null : group.returnedUnits,
    netUnits: missingSaleLines || missingReturnLines ? null : group.netUnits,
  }));
  return {
    scope: 'SELECTED_DOCUMENTS_ONLY' as const,
    periodCoverage: 'NOT_CERTIFIED' as const,
    ...summary,
    coverage: sales.unresolvedSources.length || returns.unresolvedSources.length
      ? 'INCOMPLETE' as const : summary.coverage,
    groups,
    unresolvedSaleSources: sales.unresolvedSources,
    unresolvedReturnSources: returns.unresolvedSources,
  };
}
