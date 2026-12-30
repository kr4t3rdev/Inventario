import { describe, expect, it } from 'vitest';
import { summarizeScaledOriginalAmounts, type ScaledOriginalFact } from '../temporal-scaled-original-amounts';

const fact = (kind: 'SALE' | 'RETURN', id: string, currency: string | null, scale: number | null, amountMinor: string | null): ScaledOriginalFact =>
  ({ kind, id, currency, scale, amountMinor });

describe('summarizeScaledOriginalAmounts', () => {
  it('normalizes only explicit compatible currency scales exactly and computes ticket before returns', () => {
    const result = summarizeScaledOriginalAmounts([
      fact('SALE', 's1', 'CUP', 2, '1234'), fact('SALE', 's2', 'CUP', 0, '100'),
      fact('RETURN', 'r1', 'CUP', 1, '5'),
    ]);
    expect(result.amounts.currencies).toEqual([{ currency: 'CUP', minorScale: 2, sourceScales: [0, 1, 2],
      knownSalesMinor: '11234', knownReturnsMinor: '50', salesMinor: '11234', returnsMinor: '50', netMinor: '11184' }]);
    expect(result.ticketsByCurrency[0]).toMatchObject({ currency: 'CUP', minorScale: 2,
      knownPositiveSaleDocuments: 2, ticket: { numeratorMinor: '11234', denominator: 2 } });
  });
  it('unknown scale affects only matching currency/kind and independent returned amount remains known', () => {
    const result = summarizeScaledOriginalAmounts([
      fact('SALE', 's1', 'CUP', 2, '1234'), fact('SALE', 's2', 'CUP', null, '100'),
      fact('RETURN', 'r1', 'CUP', 2, '5'), fact('SALE', 's3', 'USD', 2, '99'),
    ]);
    expect(result.amounts.currencies[0]).toMatchObject({ currency: 'CUP', knownSalesMinor: '1234',
      salesMinor: null, returnsMinor: '5', netMinor: null });
    expect(result.amounts.currencies[1]).toMatchObject({ currency: 'USD', salesMinor: '99', netMinor: '99' });
    expect(result.ticketsByCurrency[0].ticket).toBeNull();
    expect(result.diagnostics).toContainEqual({ kind: 'SALE', id: 's2', reason: 'MISSING_OR_INVALID_SCALE' });
  });
  it('does not expose known zero amount as currency value without an accredited scale', () => {
    const result = summarizeScaledOriginalAmounts([fact('SALE', 's', 'CUP', null, '0')]);
    expect(result.amounts.currencies[0]).toMatchObject({ currency: 'CUP', minorScale: null,
      knownSalesMinor: null, knownReturnsMinor: null, salesMinor: null, returnsMinor: null, netMinor: null });
    expect(result.ticketsByCurrency[0].ticket).toBeNull();
  });
  it('keeps unknown original currency from certifying any possible group', () => {
    const result = summarizeScaledOriginalAmounts([
      fact('SALE', 's1', 'USD', 2, '100'), fact('SALE', 's2', null, 2, '50'),
      fact('RETURN', 'r1', 'USD', 2, '0'),
    ]);
    expect(result.amounts.currencies[0]).toMatchObject({ knownSalesMinor: '100',
      salesMinor: null, returnsMinor: '0', netMinor: null });
  });
  it('does not round large normalized original minor units or count zero sales as positive tickets', () => {
    const result = summarizeScaledOriginalAmounts([
      fact('SALE', 's1', 'CUP', 0, '9007199254740993'), fact('SALE', 's2', 'CUP', 2, '0'),
    ]);
    expect(result.amounts.currencies[0].salesMinor).toBe('900719925474099300');
    expect(result.ticketsByCurrency[0].ticket).toEqual({ numeratorMinor: '900719925474099300', denominator: 1 });
    expect(summarizeScaledOriginalAmounts([]).amounts.coverage).toBe('NO_DOCUMENTS');
  });
});
