import { summarizeDocumentaryTicket } from './temporal-document-ticket';

export interface ScaledOriginalFact {
  kind: 'SALE' | 'RETURN';
  id: string;
  currency: string | null;
  scale: number | null;
  amountMinor: string | null;
}

const canonicalCurrency = (value: string | null) => value && value.trim() === value ? value : null;
const validScale = (value: number | null): value is number =>
  value !== null && Number.isInteger(value) && value >= 0 && value <= 18;
const validAmount = (value: string | null): value is string => value !== null && /^(0|[1-9]\d*)$/.test(value);

/** Exact original-currency grouping. Normalize only accredited compatible
 * scales to the greatest scale observed in that same currency, retaining
 * the source scales and separate known vs unknown totals.
 */
export function summarizeScaledOriginalAmounts(facts: readonly ScaledOriginalFact[]) {
  const scales = new Map<string, Set<number>>();
  const diagnostics: Array<{ kind: ScaledOriginalFact['kind']; id: string; reason: 'MISSING_OR_INVALID_SCALE' }> = [];
  for (const fact of facts) {
    const currency = canonicalCurrency(fact.currency);
    if (!validScale(fact.scale)) {
      diagnostics.push({ kind: fact.kind, id: fact.id, reason: 'MISSING_OR_INVALID_SCALE' });
      continue;
    }
    if (!currency) continue;
    const source = scales.get(currency) ?? new Set<number>();
    source.add(fact.scale);
    scales.set(currency, source);
  }
  const sourceScales = (currency: string) => [...(scales.get(currency) ?? [])].sort((a, b) => a - b);
  const minorScale = (currency: string) => {
    const source = sourceScales(currency);
    return source.length ? source[source.length - 1] : null;
  };
  const normalized = facts.map(({ kind, id, currency: sourceCurrency, scale, amountMinor }) => {
    const currency = canonicalCurrency(sourceCurrency);
    const target = currency ? minorScale(currency) : null;
    const normalizedMinor = target !== null && validScale(scale) && validAmount(amountMinor)
      ? String(BigInt(amountMinor) * BigInt('1' + '0'.repeat(target - scale))) : null;
    return { kind, id, currency, amountMinor: normalizedMinor };
  });
  const { amounts, ticketsByCurrency } = summarizeDocumentaryTicket(normalized);
  return {
    amounts: {
      ...amounts,
      currencies: amounts.currencies.map(group => {
        const scale = minorScale(group.currency);
        const unavailable = scale === null ? {
          knownSalesMinor: null, knownReturnsMinor: null, salesMinor: null, returnsMinor: null, netMinor: null,
        } : {};
        return { ...group, ...unavailable, minorScale: scale, sourceScales: sourceScales(group.currency) };
      }),
    },
    ticketsByCurrency: ticketsByCurrency.map(ticket => ({ ...ticket, minorScale: minorScale(ticket.currency) })),
    diagnostics,
  };
}
