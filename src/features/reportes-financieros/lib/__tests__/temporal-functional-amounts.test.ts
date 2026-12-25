import { describe, expect, it } from 'vitest';
import { summarizeFunctionalDocumentAmounts, type FunctionalDocumentFact } from '../temporal-functional-amounts';

const fact = (kind: 'SALE' | 'RETURN', id: string, currency: string | null, numerator: string | null, denominator = '1'): FunctionalDocumentFact =>
  ({ kind, id, currency, scale: currency ? 4 : null, valueMinor: numerator === null ? null : { numerator, denominator } });
const ratio = (numerator: string, denominator = '1') => ({ numerator, denominator });

describe('summarizeFunctionalDocumentAmounts', () => {
  it('sums exact functional ratios before display, preserves sale/return and ticket', () => {
    const result = summarizeFunctionalDocumentAmounts([
      fact('SALE', 's1', 'CUP', '100', '3'), fact('SALE', 's2', 'CUP', '100', '3'),
      fact('SALE', 's3', 'CUP', '100', '3'), fact('RETURN', 'r', 'CUP', '10'),
    ]);
    expect(result.currencies[0]).toMatchObject({
      currency: 'CUP', minorScale: 4, salesMinor: ratio('100'), returnsMinor: ratio('10'), netMinor: ratio('90'),
      ticket: ratio('100', '3'), knownPositiveSaleDocuments: 3,
      display: { sales: '0.0100', returns: '0.0010', net: '0.0090', ticket: '0.0033' },
    });
  });
  it('separates changed historical functional currencies, never consolidates incompatible groups', () => {
    const result = summarizeFunctionalDocumentAmounts([fact('SALE', 's1', 'CUP', '100'), fact('SALE', 's2', 'USD', '20')]);
    expect(result.currencies.map(({ currency, netMinor }) => [currency, netMinor])).toEqual([
      ['CUP', ratio('100')], ['USD', ratio('20')],
    ]);
    expect(result).not.toHaveProperty('netMinor');
  });
  it('keeps known subtotals yet sales/net/ticket N/D if selected sale has missing valuation', () => {
    const result = summarizeFunctionalDocumentAmounts([
      fact('SALE', 's1', 'CUP', '100'), fact('SALE', 's2', 'CUP', null),
      fact('RETURN', 'r1', 'CUP', '10'), fact('SALE', 's3', 'USD', '20'),
    ]);
    expect(result.coverage).toBe('INCOMPLETE');
    expect(result.currencies[0]).toMatchObject({ knownSalesMinor: ratio('100'), salesMinor: null,
      returnsMinor: ratio('10'), netMinor: null, ticket: null, display: { sales: null, net: null, ticket: null } });
    expect(result.currencies[1].netMinor).toEqual(ratio('20'));
  });
  it('unknown target may belong to any group; only return amount and net become uncertain', () => {
    const result = summarizeFunctionalDocumentAmounts([
      fact('SALE', 's1', 'CUP', '100'), fact('SALE', 's2', 'USD', '10'), fact('RETURN', 'r1', null, null),
    ]);
    for (const group of result.currencies) {
      expect(group.returnsMinor).toBeNull();
      expect(group.netMinor).toBeNull();
      expect(group.ticket).not.toBeNull();
    }
  });
  it('zero is evidenced but not positive denominator; invalid ratios N/D; return-only net negative', () => {
    const result = summarizeFunctionalDocumentAmounts([
      fact('SALE', 's0', 'CUP', '0'), fact('RETURN', 'r', 'CUP', '5'), fact('SALE', 'bad', 'USD', '-2'),
    ]);
    expect(result.currencies[0]).toMatchObject({ salesMinor: ratio('0'), netMinor: ratio('-5'), ticket: null });
    expect(result.currencies[1].salesMinor).toBeNull();
    expect(summarizeFunctionalDocumentAmounts([]).coverage).toBe('NO_DOCUMENTS');
  });
});
