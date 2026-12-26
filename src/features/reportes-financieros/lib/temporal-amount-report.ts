import type { TemporalProductFact } from './temporal-product-facts';
import type { readReturnDocumentaryAmounts } from './temporal-return-amount-reader';
import type { DocumentaryAmountFact } from './temporal-document-amounts';
import { summarizeDocumentaryTicket } from './temporal-document-ticket';

type ReturnRead = Awaited<ReturnType<typeof readReturnDocumentaryAmounts>>;

/** Original returns have documented amounts and currency; historical sales
 * lack a versioned documentary currency/scale. Never assign a currency
 * from the POS convention or infer functional value from a payment.
 */
export function assembleSelectedAmountReport(selected: readonly TemporalProductFact[], returns: ReturnRead) {
  const sales = selected.filter(({ kind }) => kind === 'SALE');
  const returnIds = new Set(selected.filter(({ kind }) => kind === 'RETURN').map(({ id }) => id));
  const byId = new Map<string, DocumentaryAmountFact>();
  for (const row of returns.amounts) {
    if (row.kind !== 'RETURN' || !returnIds.has(row.id)) continue;
    if (byId.has(row.id)) throw new RangeError('Devolución monetaria duplicada');
    byId.set(row.id, row);
  }
  const unresolvedReturnSources = returns.unresolvedSources.filter(({ id }) => returnIds.has(id));
  const facts: DocumentaryAmountFact[] = sales.map(({ id }) => ({ kind: 'SALE', id, currency: null, amountMinor: null }));
  for (const { kind, id } of selected) {
    if (kind !== 'RETURN') continue;
    const found = byId.get(id);
    facts.push(found ?? { kind, id, currency: null, amountMinor: null });
    if (!found && !unresolvedReturnSources.some((row) => row.id === id)) {
      unresolvedReturnSources.push({ id, reason: 'MISSING_RETURN_SOURCE' });
    }
  }

  return {
    scope: 'SELECTED_DOCUMENTS_ONLY' as const,
    periodCoverage: 'NOT_CERTIFIED' as const,
    ...summarizeDocumentaryTicket(facts),
    unresolvedSaleSources: sales.map(({ id }) => ({ id, reason: 'DOCUMENTARY_CURRENCY_SCALE_NOT_ACCREDITED' as const })),
    unresolvedReturnSources,
    functional: { status: 'NOT_CERTIFIED' as const, amount: null },
  };
}
