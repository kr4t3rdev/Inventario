import { describe, expect, it } from 'vitest';
import { assembleSelectedAmountReport } from '../temporal-amount-report';
import type { TemporalProductFact } from '../temporal-product-facts';
import type { readReturnDocumentaryAmounts } from '../temporal-return-amount-reader';
type ReturnRead = Awaited<ReturnType<typeof readReturnDocumentaryAmounts>>;
const fact = (kind: 'SALE' | 'RETURN', id: string): TemporalProductFact => ({
  kind, id, saleId: kind === 'SALE' ? id : 'older-sale', at: new Date('2026-12-01T15:00Z'),
  dateSource: kind === 'SALE' ? 'costoVentaFecha' : 'createdAt', salePointOfSaleId: 'pv',
});
const refunds = (): ReturnRead => ({
  scope: 'RETURN_DOCUMENTARY_AMOUNTS_ONLY', unresolvedSources: [],
  amounts: [
    { kind: 'RETURN', id: 'r1', currency: 'CUP', amountMinor: '12345' },
    { kind: 'RETURN', id: 'r2', currency: 'USD', amountMinor: '5' },
  ],
});
describe('assembleSelectedAmountReport', () => {
  it('preserves original return amounts while unknown sale currency/scale makes totals and tickets N/D', () => {
    const report = assembleSelectedAmountReport([fact('SALE', 's'), fact('RETURN', 'r1'), fact('RETURN', 'r2')], refunds());
    expect(report.scope).toBe('SELECTED_DOCUMENTS_ONLY');
    expect(report.periodCoverage).toBe('NOT_CERTIFIED');
    expect(report.amounts.coverage).toBe('INCOMPLETE');
    expect(report.amounts.currencies).toEqual([
      { currency: 'CUP', knownSalesMinor: '0', knownReturnsMinor: '12345', salesMinor: null, returnsMinor: '12345', netMinor: null },
      { currency: 'USD', knownSalesMinor: '0', knownReturnsMinor: '5', salesMinor: null, returnsMinor: '5', netMinor: null },
    ]);
    expect(report.ticketsByCurrency.every(ticket => ticket.ticket === null)).toBe(true);
    expect(report.unresolvedSaleSources).toEqual([{ id: 's', reason: 'DOCUMENTARY_CURRENCY_SCALE_NOT_ACCREDITED' }]);
    expect(report.functional).toMatchObject({ status: 'NOT_CERTIFIED', amount: null });
  });
  it('shows known original return-only net for selected documents, never claims period certification', () => {
    const report = assembleSelectedAmountReport([fact('RETURN', 'r1'), fact('RETURN', 'r2')], refunds());
    expect(report.amounts.currencies.map(({ netMinor }) => netMinor)).toEqual(['-12345', '-5']);
    expect(report.periodCoverage).toBe('NOT_CERTIFIED');
    expect(report.functional.amount).toBeNull();
  });
  it('does not treat a missing return projection as zero, and excludes rows outside selected set', () => {
    const r = refunds();
    const report = assembleSelectedAmountReport([fact('RETURN', 'r1'), fact('RETURN', 'missing')], r);
    expect(report.amounts.currencies).toEqual([
      { currency: 'CUP', knownSalesMinor: '0', knownReturnsMinor: '12345', salesMinor: '0', returnsMinor: null, netMinor: null },
    ]);
    expect(report.unresolvedReturnSources).toEqual([{ id: 'missing', reason: 'MISSING_RETURN_SOURCE' }]);
  });
  it('distinguishes no documents from selected sales lacking accredited amounts', () => {
    const empty: ReturnRead = { scope: 'RETURN_DOCUMENTARY_AMOUNTS_ONLY', amounts: [], unresolvedSources: [] };
    expect(assembleSelectedAmountReport([], empty).amounts.coverage).toBe('NO_DOCUMENTS');
    expect(assembleSelectedAmountReport([fact('SALE', 's')], empty).amounts.coverage).toBe('INCOMPLETE');
  });
});
