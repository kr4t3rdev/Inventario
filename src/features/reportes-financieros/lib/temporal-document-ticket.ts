import { summarizeDocumentaryAmounts, type DocumentaryAmountFact } from './temporal-document-amounts';

/**
 * Original-currency average ticket of positive, already-evidenced sale
 * documents. Returns affect documentary net, never the ticket numerator
 * or denominator. An exact ratio leaves display rounding to its own contract.
 */
export function summarizeDocumentaryTicket(facts: readonly DocumentaryAmountFact[]) {
  const amounts = summarizeDocumentaryAmounts(facts);
  const positiveCounts = new Map<string, number>();

  for (const fact of facts) {
    const { kind, currency, amountMinor } = fact;
    if (kind !== 'SALE' || !currency || currency.trim() !== currency
      || amountMinor === null || !/^[1-9]\d*$/.test(amountMinor)) continue;
    positiveCounts.set(currency, (positiveCounts.get(currency) ?? 0) + 1);
  }

  const ticketsByCurrency = amounts.currencies.map(({ currency, salesMinor }) => {
    const knownPositiveSaleDocuments = positiveCounts.get(currency) ?? 0;
    const identity = { currency, knownPositiveSaleDocuments };
    // The total may include unknown sale amounts or unassigned currencies;
    // the count of known positive documents cannot certify their average.
    if (salesMinor === null) {
      return { ...identity, status: 'INCOMPLETE_SALES_EVIDENCE' as const, ticket: null };
    }
    if (knownPositiveSaleDocuments === 0) {
      return { ...identity, status: 'NO_POSITIVE_SALES' as const, ticket: null };
    }
    return {
      ...identity, status: 'AVAILABLE' as const,
      // Zero-valued documents add nothing to this exact numerator.
      ticket: { numeratorMinor: salesMinor, denominator: knownPositiveSaleDocuments },
    };
  });
  return { amounts, ticketsByCurrency };
}
