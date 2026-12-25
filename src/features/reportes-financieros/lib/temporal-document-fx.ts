type DocumentKind = 'SALE' | 'RETURN';

export interface DocumentaryRateEvidence {
  provenance: 'VERIFIED_DOCUMENTARY_HISTORICAL' | 'PAYMENT_RECONCILIATION' | 'CURRENT_CATALOG' | 'UNVERIFIED';
  documentKind: DocumentKind;
  documentId: string;
  originalCurrency: string;
  functionalCurrency: string;
  /** Functional major units per original major unit, as an exact ratio. */
  rateNumerator: string;
  rateDenominator: string;
  rateEffectiveAt: Date | null;
  evidenceRef: string;
}

export interface DocumentaryFxInput {
  kind: DocumentKind;
  id: string;
  amountMinor: string | null;
  originalCurrency: string | null;
  originalMinorScale: number | null;
  functionalCurrency: string | null;
  functionalMinorScale: number | null;
  documentEffectiveAt: Date | null;
  evidence: DocumentaryRateEvidence | null;
}

const canonicalId = (value: string | null) => value && value.trim() === value ? value : null;
const validScale = (value: number | null): value is number =>
  value !== null && Number.isInteger(value) && value >= 0 && value <= 18;
const validInstant = (value: Date | null): value is Date =>
  value !== null && Number.isFinite(value.getTime());
const powerOfTen = (scale: number) => BigInt('1' + '0'.repeat(scale));
const positiveInteger = (value: string) => /^[1-9]\d*$/.test(value);
const nonnegativeInteger = (value: string) => /^(0|[1-9]\d*)$/.test(value);

function reduced(numerator: bigint, denominator: bigint) {
  let a = numerator;
  let b = denominator;
  while (b !== BigInt(0)) [a, b] = [b, a % b];
  return { numerator: (numerator / a).toString(), denominator: (denominator / a).toString() };
}

function unresolved(functionalCurrency: string | null, reason: string) {
  return { status: 'UNRESOLVED' as const, functionalCurrency, valueMinor: null, basis: null, reason };
}

/**
 * Exact conversion of an already-selected documentary amount. Evidence
 * authenticity and scale must be established by a separate source adapter;
 * these structural checks do not certify a stored rate. No lookup or rounding.
 */
export function valueDocumentaryAmount(input: DocumentaryFxInput) {
  const original = canonicalId(input.originalCurrency);
  const functional = canonicalId(input.functionalCurrency);
  if (!original || !functional) return unresolved(functional, 'MISSING_CURRENCY');
  if (!validScale(input.originalMinorScale) || !validScale(input.functionalMinorScale)) {
    return unresolved(functional, 'MISSING_OR_INVALID_SCALE');
  }
  if (input.amountMinor === null || !nonnegativeInteger(input.amountMinor)) {
    return unresolved(functional, 'MISSING_OR_INVALID_AMOUNT');
  }
  if (!validInstant(input.documentEffectiveAt)) return unresolved(functional, 'MISSING_DOCUMENT_INSTANT');

  const numerator = BigInt(input.amountMinor) * powerOfTen(input.functionalMinorScale);
  const denominator = powerOfTen(input.originalMinorScale);
  if (original === functional) {
    return {
      status: 'VALUED' as const, functionalCurrency: functional,
      valueMinor: reduced(numerator, denominator), basis: 'SAME_CURRENCY' as const, reason: null,
    };
  }

  const rate = input.evidence;
  if (!rate || rate.provenance !== 'VERIFIED_DOCUMENTARY_HISTORICAL'
    || rate.documentKind !== input.kind || rate.documentId !== input.id
    || rate.originalCurrency !== original || rate.functionalCurrency !== functional
    || !canonicalId(rate.evidenceRef)
    || !positiveInteger(rate.rateNumerator) || !positiveInteger(rate.rateDenominator)
    || !validInstant(rate.rateEffectiveAt) || rate.rateEffectiveAt > input.documentEffectiveAt) {
    return unresolved(functional, 'MISSING_OR_UNVERIFIED_RATE');
  }
  return {
    status: 'VALUED' as const, functionalCurrency: functional,
    valueMinor: reduced(numerator * BigInt(rate.rateNumerator), denominator * BigInt(rate.rateDenominator)),
    basis: 'DOCUMENTARY_HISTORICAL' as const, reason: null,
  };
}
