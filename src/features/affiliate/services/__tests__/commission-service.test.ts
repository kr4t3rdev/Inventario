import { describe, expect, it } from 'vitest';
import { calculateAffiliateCommission } from '../commission-service';

describe('R29 #208 exact cent rounding', () => {
  it('rounds 5% of 42.30 to 2.12, not a binary floating-point approximation', () => {
    expect(calculateAffiliateCommission({ confirmedSalesCountAfterConfirmation: 1, basePlanPriceUsd: 42.30 }).commissionAmount).toBe(2.12);
  });
});
