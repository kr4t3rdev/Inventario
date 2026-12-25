import { describe, expect, it } from 'vitest';
import { summarizeDocumentaryAmounts, type DocumentaryAmountFact } from '../temporal-document-amounts';

const sale = (id: string, currency: string | null, amountMinor: string | null): DocumentaryAmountFact =>
  ({ kind: 'SALE', id, currency, amountMinor });
const refund = (id: string, currency: string | null, amountMinor: string | null): DocumentaryAmountFact =>
  ({ kind: 'RETURN', id, currency, amountMinor });

describe('summarizeDocumentaryAmounts', () => {
  it('keeps original currencies separate and conserves exact documented amounts above Number precision', () => {
    const result = summarizeDocumentaryAmounts([
      sale('v1', 'CUP', '9007199254740993'), sale('v2', 'CUP', '3'), refund('d1', 'CUP', '1'),
      sale('v3', 'USD', '1000'),
    ]);
    expect(result.coverage).toBe('COMPLETE');
    expect(result.currencies).toEqual([
      { currency: 'CUP', knownSalesMinor: '9007199254740996', knownReturnsMinor: '1',
        salesMinor: '9007199254740996', returnsMinor: '1', netMinor: '9007199254740995' },
      { currency: 'USD', knownSalesMinor: '1000', knownReturnsMinor: '0',
        salesMinor: '1000', returnsMinor: '0', netMinor: '1000' },
    ]);
    expect(result).not.toHaveProperty('functionalTotal');
    expect(JSON.parse(JSON.stringify(result))).toEqual(result);
  });

  it('includes a return on its own documentary date without requiring a positive sale in the period', () => {
    const result = summarizeDocumentaryAmounts([refund('prior-sale-return', 'CUP', '50')]);
    expect(result.currencies[0]).toMatchObject({ salesMinor: '0', returnsMinor: '50', netMinor: '-50' });
  });

  it('distinguishes an evidenced zero from missing or invalid amount in the same currency', () => {
    const result = summarizeDocumentaryAmounts([
      sale('zero', 'CUP', '0'), sale('known', 'CUP', '30'),
      sale('missing', 'CUP', null), refund('negative', 'USD', '-1'),
      refund('fraction', 'USD', '1.10'),
    ]);
    expect(result.coverage).toBe('INCOMPLETE');
    expect(result.currencies).toEqual([
      { currency: 'CUP', knownSalesMinor: '30', knownReturnsMinor: '0',
        salesMinor: null, returnsMinor: '0', netMinor: null },
      { currency: 'USD', knownSalesMinor: '0', knownReturnsMinor: '0',
        salesMinor: '0', returnsMinor: null, netMinor: null },
    ]);
    expect(result.unresolved).toEqual([
      { kind: 'SALE', id: 'missing', currency: 'CUP', reason: 'MISSING_OR_INVALID_AMOUNT' },
      { kind: 'RETURN', id: 'negative', currency: 'USD', reason: 'MISSING_OR_INVALID_AMOUNT' },
      { kind: 'RETURN', id: 'fraction', currency: 'USD', reason: 'MISSING_OR_INVALID_AMOUNT' },
    ]);
    expect(summarizeDocumentaryAmounts([sale('zero', 'CUP', '0')]).currencies[0].salesMinor).toBe('0');
  });

  it('does not attribute a missing currency to any known total', () => {
    const result = summarizeDocumentaryAmounts([
      sale('known', 'CUP', '100'), refund('known-return', 'CUP', '30'),
      sale('unknown', null, '100'),
    ]);
    expect(result.coverage).toBe('INCOMPLETE');
    expect(result.currencies[0]).toMatchObject({
      knownSalesMinor: '100', knownReturnsMinor: '30', salesMinor: null, returnsMinor: '30', netMinor: null,
    });
    expect(result.unresolved).toEqual([{ kind: 'SALE', id: 'unknown', currency: null, reason: 'MISSING_CURRENCY' }]);
    expect(summarizeDocumentaryAmounts([sale('unknown', null, '100')]).currencies).toEqual([]);
  });

  it('rejects duplicate documentary identities, without conflating a sale and a return', () => {
    expect(() => summarizeDocumentaryAmounts([sale('v1', 'CUP', '100'), sale('v1', 'CUP', '100')])).toThrow(RangeError);
    expect(summarizeDocumentaryAmounts([sale('v1', 'CUP', '100'), refund('v1', 'CUP', '10')]).currencies[0].netMinor).toBe('90');
  });

  it('does not invent a currency or a total for an empty period', () => {
    expect(summarizeDocumentaryAmounts([])).toEqual({ coverage: 'NO_DOCUMENTS', currencies: [], unresolved: [] });
  });
});
