import { presentExactMinorRational, sumExactMinorRationals, type ExactMinorRational } from './temporal-rational-presentation';

export interface FunctionalDocumentFact {
  kind: 'SALE' | 'RETURN';
  id: string;
  currency: string | null;
  scale: number | null;
  valueMinor: ExactMinorRational | null;
}
type Kind = FunctionalDocumentFact['kind'];
type Bucket = { values: ExactMinorRational[]; incomplete: boolean };
const empty = (): Bucket => ({ values: [], incomplete: false });
const validValue = (value: ExactMinorRational | null): value is ExactMinorRational =>
  value !== null && /^(0|[1-9]\d*)$/.test(value.numerator) && /^[1-9]\d*$/.test(value.denominator);
const display = (value: ExactMinorRational | null) => value === null ? null : presentExactMinorRational(value, 4);
const negated = (value: ExactMinorRational): ExactMinorRational =>
  ({ ...value, numerator: value.numerator === '0' ? '0' : '-' + value.numerator });

/** Accumulate only certified functional values at approved scale 4,
 * separately for each historical functional currency. Missing target
 * can belong to any group; known amounts remain visible, never totals.
 */
export function summarizeFunctionalDocumentAmounts(facts: readonly FunctionalDocumentFact[]) {
  const byCurrency = new Map<string, Record<Kind, Bucket>>();
  const unknownTarget = new Set<Kind>();
  const unresolved: Array<{ kind: Kind; id: string; reason: string }> = [];
  const seen = new Set<string>();
  for (const { kind, id, currency, scale, valueMinor } of facts) {
    const identity = kind + ':' + id;
    if (seen.has(identity)) throw new RangeError('Documento funcional duplicado');
    seen.add(identity);
    if (!currency || currency.trim() !== currency) {
      unknownTarget.add(kind);
      unresolved.push({ kind, id, reason: 'MISSING_FUNCTIONAL_CURRENCY' });
      continue;
    }
    const group = byCurrency.get(currency) ?? { SALE: empty(), RETURN: empty() };
    byCurrency.set(currency, group);
    if (scale !== 4 || !validValue(valueMinor)) {
      group[kind].incomplete = true;
      unresolved.push({ kind, id, reason: 'MISSING_OR_INVALID_FUNCTIONAL_VALUE' });
      continue;
    }
    group[kind].values.push(valueMinor);
  }
  const currencies = [...byCurrency.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([currency, groups]) => {
    const knownSalesMinor = sumExactMinorRationals(groups.SALE.values);
    const knownReturnsMinor = sumExactMinorRationals(groups.RETURN.values);
    const salesMinor = groups.SALE.incomplete || unknownTarget.has('SALE') ? null : knownSalesMinor;
    const returnsMinor = groups.RETURN.incomplete || unknownTarget.has('RETURN') ? null : knownReturnsMinor;
    const netMinor = salesMinor && returnsMinor ? sumExactMinorRationals([salesMinor, negated(returnsMinor)]) : null;
    const knownPositiveSaleDocuments = groups.SALE.values.filter(value => value.numerator !== '0').length;
    const ticket = salesMinor && knownPositiveSaleDocuments > 0
      ? sumExactMinorRationals([{ numerator: salesMinor.numerator,
        denominator: String(BigInt(salesMinor.denominator) * BigInt(knownPositiveSaleDocuments)) }])
      : null;
    return {
      currency, minorScale: 4, knownSalesMinor, knownReturnsMinor, salesMinor, returnsMinor, netMinor,
      knownPositiveSaleDocuments, ticket,
      display: { sales: display(salesMinor), returns: display(returnsMinor), net: display(netMinor), ticket: display(ticket) },
    };
  });
  return {
    coverage: !facts.length ? 'NO_DOCUMENTS' as const : unresolved.length ? 'INCOMPLETE' as const : 'COMPLETE' as const,
    currencies, unresolved,
  };
}
