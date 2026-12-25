import { describe, expect, it } from 'vitest';
import { summarizeDocumentaryTicket } from '../temporal-document-ticket';
import type { DocumentaryAmountFact } from '../temporal-document-amounts';

const sale = (id: string, currency: string | null, amountMinor: string | null): DocumentaryAmountFact =>
  ({ kind: 'SALE', id, currency, amountMinor });
const refund = (id: string, currency: string | null, amountMinor: string | null): DocumentaryAmountFact =>
  ({ kind: 'RETURN', id, currency, amountMinor });

describe('summarizeDocumentaryTicket', () => {
  it('uses positive documentary sales before returns and preserves separate original-currency net', () => {
    const result = summarizeDocumentaryTicket([
      sale('v1', 'CUP', '10000'), sale('v2', 'CUP', '20000'), refund('old-refund', 'CUP', '5000'),
      sale('u1', 'USD', '500'), sale('u-zero', 'USD', '0'),
    ]);
    expect(result.ticketsByCurrency).toEqual([
      { currency: 'CUP', status: 'AVAILABLE', knownPositiveSaleDocuments: 2,
        ticket: { numeratorMinor: '30000', denominator: 2 } },
      { currency: 'USD', status: 'AVAILABLE', knownPositiveSaleDocuments: 1,
        ticket: { numeratorMinor: '500', denominator: 1 } },
    ]);
    expect(result.amounts.currencies[0]).toMatchObject({
      salesMinor: '30000', returnsMinor: '5000', netMinor: '25000',
    });
    expect(result).not.toHaveProperty('functionalTicket');
  });

  it('preserves exact rational precision without rounding fractional minor-unit averages', () => {
    const result = summarizeDocumentaryTicket([
      sale('v1', 'CUP', '1'), sale('v2', 'CUP', '1'), sale('v3', 'CUP', '98'),
      sale('u1', 'USD', '9007199254740993'), sale('u2', 'USD', '2'),
    ]);
    expect(result.ticketsByCurrency[0].ticket).toEqual({ numeratorMinor: '100', denominator: 3 });
    expect(result.ticketsByCurrency[1].ticket).toEqual({ numeratorMinor: '9007199254740995', denominator: 2 });
    expect(JSON.parse(JSON.stringify(result))).toEqual(result);
  });

  it('returns N/D with no positive sales, even in a return-only or zero-value period', () => {
    const result = summarizeDocumentaryTicket([refund('d', 'CUP', '50'), sale('zero', 'USD', '0')]);
    expect(result.ticketsByCurrency).toEqual([
      { currency: 'CUP', status: 'NO_POSITIVE_SALES', knownPositiveSaleDocuments: 0, ticket: null },
      { currency: 'USD', status: 'NO_POSITIVE_SALES', knownPositiveSaleDocuments: 0, ticket: null },
    ]);
    expect(result.amounts.currencies[0].netMinor).toBe('-50');
    expect(summarizeDocumentaryTicket([]).ticketsByCurrency).toEqual([]);
  });

  it('returns N/D when positive sale amount evidence is incomplete, even with a known subtotal', () => {
    const result = summarizeDocumentaryTicket([
      sale('known', 'CUP', '100'), sale('missing', 'CUP', null), sale('usd', 'USD', '50'),
    ]);
    expect(result.ticketsByCurrency).toEqual([
      { currency: 'CUP', status: 'INCOMPLETE_SALES_EVIDENCE', knownPositiveSaleDocuments: 1, ticket: null },
      { currency: 'USD', status: 'AVAILABLE', knownPositiveSaleDocuments: 1,
        ticket: { numeratorMinor: '50', denominator: 1 } },
    ]);
    expect(result.amounts.currencies[0].knownSalesMinor).toBe('100');
  });

  it('does not invent the currency for a missing sale or conflate an unresolved return with ticket evidence', () => {
    const noCurrency = summarizeDocumentaryTicket([sale('known', 'CUP', '100'), sale('unknown', null, '50')]);
    expect(noCurrency.ticketsByCurrency[0]).toMatchObject({
      status: 'INCOMPLETE_SALES_EVIDENCE', ticket: null,
    });
    const returnUnknown = summarizeDocumentaryTicket([sale('known', 'CUP', '100'), refund('unknown', null, '20')]);
    expect(returnUnknown.ticketsByCurrency[0]).toMatchObject({
      status: 'AVAILABLE', ticket: { numeratorMinor: '100', denominator: 1 },
    });
    expect(returnUnknown.amounts.currencies[0].netMinor).toBeNull();
  });

  it('does not duplicate a positive document in the numerator or denominator', () => {
    expect(() => summarizeDocumentaryTicket([sale('v', 'CUP', '100'), sale('v', 'CUP', '100')])).toThrow(RangeError);
  });
});
