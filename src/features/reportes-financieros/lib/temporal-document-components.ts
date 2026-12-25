export interface DocumentarySaleComponents {
  currency: string | null;
  /** The source must establish that no non-merchandise sale component is mixed. */
  scope: 'PRODUCT_ONLY' | 'MIXED_OR_UNVERIFIED';
  totalMinor: string | null;
  merchandiseSubtotalMinor: string | null;
  /** Combined discount, already reflected in total (manual + applicable coupon). */
  combinedDiscountMinor: string | null;
  taxMinor: string | null;
  transportMinor: string | null;
}

type UnavailableReason = 'MISSING_CURRENCY' | 'MISSING_OR_INVALID_COMPONENT'
  | 'COMPONENTS_DO_NOT_RECONCILE' | 'PRODUCT_ONLY_SCOPE_NOT_VERIFIED';

function exactMinor(value: string | null): bigint | null {
  return value !== null && /^(0|[1-9]\d*)$/.test(value) ? BigInt(value) : null;
}

function unavailable(
  status: 'INCOMPLETE' | 'INCONSISTENT' | 'NOT_APPLICABLE',
  reason: UnavailableReason,
) {
  return {
    status, reason, merchandiseNetMinor: null, discountMinor: null,
    taxMinor: null, transportMinor: null,
  };
}

/**
 * Reconciles already-evidenced original-currency components of a sale.
 * The documentary total is independent evidence, not reconstructed here.
 * A missing component is not a zero or a residual; mixed documents do not
 * establish merchandise income. No return, FX or source-field inference.
 */
export function decomposeDocumentarySale(source: DocumentarySaleComponents) {
  const currency = source.currency && source.currency.trim() === source.currency
    ? source.currency : null;
  const total = exactMinor(source.totalMinor);
  const identity = {
    currency, scope: source.scope,
    documentaryTotalMinor: currency !== null && total !== null ? total.toString() : null,
  };
  if (currency === null) {
    return { ...identity, breakdown: unavailable('INCOMPLETE', 'MISSING_CURRENCY') };
  }
  if (source.scope !== 'PRODUCT_ONLY') {
    return { ...identity, breakdown: unavailable('NOT_APPLICABLE', 'PRODUCT_ONLY_SCOPE_NOT_VERIFIED') };
  }

  const subtotal = exactMinor(source.merchandiseSubtotalMinor);
  const discount = exactMinor(source.combinedDiscountMinor);
  const tax = exactMinor(source.taxMinor);
  const transport = exactMinor(source.transportMinor);
  if (total === null || subtotal === null || discount === null || tax === null || transport === null) {
    return { ...identity, breakdown: unavailable('INCOMPLETE', 'MISSING_OR_INVALID_COMPONENT') };
  }

  const merchandiseNet = subtotal - discount;
  if (discount > subtotal || merchandiseNet + tax + transport !== total) {
    return { ...identity, breakdown: unavailable('INCONSISTENT', 'COMPONENTS_DO_NOT_RECONCILE') };
  }
  return {
    ...identity,
    breakdown: {
      status: 'VERIFIED' as const, reason: null,
      merchandiseNetMinor: merchandiseNet.toString(),
      discountMinor: discount.toString(), taxMinor: tax.toString(), transportMinor: transport.toString(),
    },
  };
}
