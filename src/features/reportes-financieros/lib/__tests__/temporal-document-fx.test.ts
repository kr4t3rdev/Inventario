import { describe, expect, it } from 'vitest';
import { valueDocumentaryAmount, type DocumentaryFxInput, type DocumentaryRateEvidence } from '../temporal-document-fx';

const dt = (value: string) => new Date(value);
const evidence = (overrides: Partial<DocumentaryRateEvidence> = {}): DocumentaryRateEvidence => ({
  provenance: 'VERIFIED_DOCUMENTARY_HISTORICAL', documentKind: 'SALE', documentId: 'v',
  originalCurrency: 'USD', functionalCurrency: 'CUP',
  rateNumerator: '120', rateDenominator: '1', rateEffectiveAt: dt('2026-12-01T08:00Z'),
  evidenceRef: 'synthetic-proof', ...overrides,
});
const input = (overrides: Partial<DocumentaryFxInput> = {}): DocumentaryFxInput => ({
  kind: 'SALE', id: 'v', amountMinor: '1000', originalCurrency: 'USD', originalMinorScale: 2,
  functionalCurrency: 'CUP', functionalMinorScale: 2, documentEffectiveAt: dt('2026-12-01T12:00Z'),
  evidence: evidence(), ...overrides,
});

describe('valueDocumentaryAmount', () => {
  it('applies the explicit historical source→functional major-unit ratio using both evidenced scales', () => {
    expect(valueDocumentaryAmount(input())).toEqual({
      status: 'VALUED', functionalCurrency: 'CUP',
      valueMinor: { numerator: '120000', denominator: '1' }, basis: 'DOCUMENTARY_HISTORICAL', reason: null,
    });
    const fractional = valueDocumentaryAmount(input({
      amountMinor: '1', originalCurrency: 'JPY', originalMinorScale: 0, functionalCurrency: 'USD',
      evidence: evidence({ originalCurrency: 'JPY', functionalCurrency: 'USD', rateNumerator: '4', rateDenominator: '1000' }),
    }));
    expect(fractional.valueMinor).toEqual({ numerator: '2', denominator: '5' });
    expect(JSON.parse(JSON.stringify(fractional))).toEqual(fractional);
  });

  it('preserves identity scale re-expression without inventing a rate for same currency', () => {
    const result = valueDocumentaryAmount(input({
      amountMinor: '123', originalCurrency: 'CUP', functionalMinorScale: 4, evidence: null,
    }));
    expect(result).toEqual({
      status: 'VALUED', functionalCurrency: 'CUP', valueMinor: { numerator: '12300', denominator: '1' },
      basis: 'SAME_CURRENCY', reason: null,
    });
  });

  it('does not convert foreign documentary values without historical proof, including a foreign zero', () => {
    for (const amountMinor of ['1000', '0']) {
      const result = valueDocumentaryAmount(input({ amountMinor, evidence: null }));
      expect(result).toMatchObject({ status: 'UNRESOLVED', valueMinor: null, basis: null, reason: 'MISSING_OR_UNVERIFIED_RATE' });
    }
    for (const provenance of ['PAYMENT_RECONCILIATION', 'CURRENT_CATALOG', 'UNVERIFIED'] as const) {
      expect(valueDocumentaryAmount(input({ evidence: evidence({ provenance }) })).valueMinor).toBeNull();
    }
  });

  it('requires the document linkage, original/functional pair and effective-date boundary', () => {
    const mismatches = [
      evidence({ documentId: 'other' }),
      evidence({ documentKind: 'RETURN' }),
      evidence({ functionalCurrency: 'EUR' }),
      evidence({ originalCurrency: 'EUR' }),
      evidence({ evidenceRef: '' }),
      evidence({ rateEffectiveAt: dt('2026-12-01T12:00:00.001Z') }),
      evidence({ rateEffectiveAt: dt('invalid') }),
    ];
    for (const rate of mismatches) {
      expect(valueDocumentaryAmount(input({ evidence: rate })).valueMinor).toBeNull();
    }
    expect(valueDocumentaryAmount(input({ evidence: evidence({ rateEffectiveAt: dt('2026-12-01T12:00Z') }) })).status).toBe('VALUED');
  });

  it('requires scale and amount evidence and a finite positive historical ratio', () => {
    expect(valueDocumentaryAmount(input({ originalMinorScale: null })).reason).toBe('MISSING_OR_INVALID_SCALE');
    expect(valueDocumentaryAmount(input({ functionalMinorScale: -1 })).valueMinor).toBeNull();
    expect(valueDocumentaryAmount(input({ amountMinor: null })).reason).toBe('MISSING_OR_INVALID_AMOUNT');
    for (const rate of [evidence({ rateNumerator: '0' }), evidence({ rateDenominator: '0' }), evidence({ rateNumerator: '-1' })]) {
      expect(valueDocumentaryAmount(input({ evidence: rate })).valueMinor).toBeNull();
    }
  });

  it('values the nonnegative return magnitude on its own documented date only with linked historical evidence', () => {
    const result = valueDocumentaryAmount(input({
      kind: 'RETURN', id: 'd', amountMinor: '9007199254740993',
      documentEffectiveAt: dt('2026-12-03T12:00Z'),
      evidence: evidence({ documentKind: 'RETURN', documentId: 'd', rateNumerator: '3', rateDenominator: '2' }),
    }));
    expect(result.valueMinor).toEqual({ numerator: '27021597764222979', denominator: '2' });
  });
});
