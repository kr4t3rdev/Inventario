import { describe, expect, it } from 'vitest';
import { assembleAccreditedMoneyReport } from '../temporal-accredited-money-report';
import type { readSelectedMoneySnapshots } from '../temporal-money-snapshot-reader';
import type { readReturnDocumentaryAmounts } from '../temporal-return-amount-reader';
import type { TemporalProductFact } from '../temporal-product-facts';

type Read = Awaited<ReturnType<typeof readSelectedMoneySnapshots>>;
type Legacy = Awaited<ReturnType<typeof readReturnDocumentaryAmounts>>;
const fact = (kind: 'SALE' | 'RETURN', id: string): TemporalProductFact => ({
  kind, id, saleId: kind === 'SALE' ? id : 'old', at: new Date('2026-12-01T12:00Z'),
  dateSource: kind === 'SALE' ? 'costoVentaFecha' : 'createdAt', salePointOfSaleId: 'pv',
});
const available = (kind: 'SALE' | 'RETURN', id: string, currency: string, scale: number, amountMinor: string): Read['documents'][number] => ({
  kind, id, snapshotId: 'snapshot-' + id, status: 'AVAILABLE', reason: null,
  original: { currency, scale, amountMinor },
  functional: { currency: 'CUP', scale: 4, valueMinor: { numerator: amountMinor, denominator: '1' }, reason: null },
  components: null, states: { original: 'ACCREDITED', components: kind === 'RETURN' ? 'NOT_APPLICABLE' : 'NOT_AVAILABLE', functional: 'ACCREDITED' },
});
const missing = (kind: 'SALE' | 'RETURN', id: string, status: 'MISSING' | 'UNRESOLVED' = 'MISSING'): Read['documents'][number] => ({
  kind, id, snapshotId: status === 'MISSING' ? null : 'conflict', status, reason: 'NO_EVIDENCE',
  original: { currency: null, scale: null, amountMinor: null },
  functional: { currency: null, scale: null, valueMinor: null, reason: 'NO_EVIDENCE' }, components: null,
  states: { original: status === 'MISSING' ? 'NOT_AVAILABLE' : 'CONFLICT', components: kind === 'RETURN' ? 'NOT_APPLICABLE' : 'NOT_AVAILABLE', functional: 'NOT_AVAILABLE' },
});
const legacy = (...amounts: Legacy['amounts']): Legacy => ({
  scope: 'RETURN_DOCUMENTARY_AMOUNTS_ONLY', amounts, unresolvedSources: [],
});
describe('assembleAccreditedMoneyReport', () => {
  it('composes accredited sale and return, correct original scale and separate functional values', () => {
    const result = assembleAccreditedMoneyReport([fact('SALE', 's'), fact('RETURN', 'r')],
      { documents: [available('SALE', 's', 'CUP', 2, '1000'), available('RETURN', 'r', 'CUP', 1, '5')] }, legacy());
    expect(result.amounts.currencies[0]).toMatchObject({ currency: 'CUP', minorScale: 2,
      salesMinor: '1000', returnsMinor: '50', netMinor: '950' });
    expect(result.functional.currencies[0]).toMatchObject({ salesMinor: { numerator: '1000', denominator: '1' },
      returnsMinor: { numerator: '5', denominator: '1' }, netMinor: { numerator: '995', denominator: '1' } });
    expect(result.periodCoverage).toBe('NOT_CERTIFIED');
    expect(result.functional.amount).toBeNull();
  });
  it('allows explicit legacy return scale 2 only if snapshot absent, with no functional inference', () => {
    const result = assembleAccreditedMoneyReport([fact('RETURN', 'r')], { documents: [missing('RETURN', 'r')] },
      legacy({ kind: 'RETURN', id: 'r', currency: 'USD', amountMinor: '12345' }));
    expect(result.amounts.currencies[0]).toMatchObject({ currency: 'USD', minorScale: 2, returnsMinor: '12345' });
    expect(result.functional.coverage).toBe('INCOMPLETE');
    expect(result.functional.currencies).toEqual([]);
  });
  it('does not bypass conflicting latest snapshot by using legacy return, nor count rows outside selection', () => {
    const result = assembleAccreditedMoneyReport([fact('RETURN', 'r')], { documents: [
      missing('RETURN', 'r', 'UNRESOLVED'), available('RETURN', 'outside', 'CUP', 2, '50'),
    ] }, legacy({ kind: 'RETURN', id: 'r', currency: 'USD', amountMinor: '12345' }));
    expect(result.amounts.coverage).toBe('INCOMPLETE');
    expect(result.amounts.currencies).toEqual([]);
    expect(result.unresolvedReturnSources).toContainEqual({ id: 'r', reason: 'NO_EVIDENCE' });
  });
  it('keeps selected sale lacking evidence N/D while historical return stays known', () => {
    const result = assembleAccreditedMoneyReport([fact('SALE', 's'), fact('RETURN', 'r')], {
      documents: [missing('SALE', 's'), missing('RETURN', 'r')],
    }, legacy({ kind: 'RETURN', id: 'r', currency: 'CUP', amountMinor: '5' }));
    expect(result.amounts.currencies[0]).toMatchObject({ salesMinor: null, returnsMinor: '5', netMinor: null });
    expect(result.ticketsByCurrency[0].ticket).toBeNull();
    expect(result.unresolvedSaleSources).toHaveLength(1);
  });
  it('no documents yields no fabricated group and duplicate selection rejected', () => {
    expect(assembleAccreditedMoneyReport([], { documents: [] }, legacy()).amounts.coverage).toBe('NO_DOCUMENTS');
    expect(() => assembleAccreditedMoneyReport([fact('SALE', 's'), fact('SALE', 's')], { documents: [] }, legacy())).toThrow(RangeError);
  });
});
