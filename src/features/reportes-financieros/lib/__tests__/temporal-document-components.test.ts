import { describe, expect, it } from 'vitest';
import { decomposeDocumentarySale, type DocumentarySaleComponents } from '../temporal-document-components';

const sale = (overrides: Partial<DocumentarySaleComponents> = {}): DocumentarySaleComponents => ({
  currency: 'CUP', scope: 'PRODUCT_ONLY',
  totalMinor: '10300', merchandiseSubtotalMinor: '10000', combinedDiscountMinor: '1000',
  taxMinor: '800', transportMinor: '500', ...overrides,
});
const unavailable = (status: string, reason: string) => ({
  status, reason, merchandiseNetMinor: null, discountMinor: null, taxMinor: null, transportMinor: null,
});

describe('decomposeDocumentarySale', () => {
  it('preserves net documentary total and separates merchandise, discount, tax and transport exactly', () => {
    expect(decomposeDocumentarySale(sale())).toEqual({
      currency: 'CUP', scope: 'PRODUCT_ONLY', documentaryTotalMinor: '10300',
      breakdown: {
        status: 'VERIFIED', reason: null, merchandiseNetMinor: '9000',
        discountMinor: '1000', taxMinor: '800', transportMinor: '500',
      },
    });
  });

  it('accepts documented zero components without mistaking them for missing evidence', () => {
    const result = decomposeDocumentarySale(sale({
      totalMinor: '0', merchandiseSubtotalMinor: '10000', combinedDiscountMinor: '10000',
      taxMinor: '0', transportMinor: '0',
    }));
    expect(result.breakdown).toEqual({
      status: 'VERIFIED', reason: null, merchandiseNetMinor: '0',
      discountMinor: '10000', taxMinor: '0', transportMinor: '0',
    });
    expect(result.documentaryTotalMinor).toBe('0');
  });

  it('does not infer a missing component from a known total or recalculate a missing total', () => {
    const missingTax = decomposeDocumentarySale(sale({ taxMinor: null }));
    expect(missingTax.documentaryTotalMinor).toBe('10300');
    expect(missingTax.breakdown).toEqual(unavailable('INCOMPLETE', 'MISSING_OR_INVALID_COMPONENT'));
    const missingTotal = decomposeDocumentarySale(sale({ totalMinor: null }));
    expect(missingTotal.documentaryTotalMinor).toBeNull();
    expect(missingTotal.breakdown).toEqual(unavailable('INCOMPLETE', 'MISSING_OR_INVALID_COMPONENT'));
  });

  it('refuses inconsistent component totals and inappropriate discounts without altering documentary total', () => {
    const wrongSum = decomposeDocumentarySale(sale({ totalMinor: '10299' }));
    expect(wrongSum.documentaryTotalMinor).toBe('10299');
    expect(wrongSum.breakdown).toEqual(unavailable('INCONSISTENT', 'COMPONENTS_DO_NOT_RECONCILE'));
    const excessDiscount = decomposeDocumentarySale(sale({
      merchandiseSubtotalMinor: '100', combinedDiscountMinor: '101',
      taxMinor: '2', transportMinor: '0', totalMinor: '1',
    }));
    expect(excessDiscount.breakdown).toEqual(unavailable('INCONSISTENT', 'COMPONENTS_DO_NOT_RECONCILE'));
  });

  it('does not label a mixed or unverified sale as merchandise income', () => {
    const result = decomposeDocumentarySale(sale({ scope: 'MIXED_OR_UNVERIFIED' }));
    expect(result.scope).toBe('MIXED_OR_UNVERIFIED');
    expect(result.documentaryTotalMinor).toBe('10300');
    expect(result.breakdown).toEqual(unavailable('NOT_APPLICABLE', 'PRODUCT_ONLY_SCOPE_NOT_VERIFIED'));
  });

  it('requires evidenced original currency and exact integer minor units, including values above Number precision', () => {
    const noCurrency = decomposeDocumentarySale(sale({ currency: null }));
    expect(noCurrency.documentaryTotalMinor).toBeNull();
    expect(noCurrency.breakdown).toEqual(unavailable('INCOMPLETE', 'MISSING_CURRENCY'));
    expect(decomposeDocumentarySale(sale({ transportMinor: '0.01' })).breakdown)
      .toEqual(unavailable('INCOMPLETE', 'MISSING_OR_INVALID_COMPONENT'));
    const exact = decomposeDocumentarySale(sale({
      merchandiseSubtotalMinor: '9007199254740993', combinedDiscountMinor: '1',
      taxMinor: '2', transportMinor: '3', totalMinor: '9007199254740997',
    }));
    expect(exact.breakdown).toMatchObject({ status: 'VERIFIED', merchandiseNetMinor: '9007199254740992' });
    expect(JSON.parse(JSON.stringify(exact))).toEqual(exact);
  });
});
