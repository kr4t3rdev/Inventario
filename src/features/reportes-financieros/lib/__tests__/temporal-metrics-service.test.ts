import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readTemporalDocumentSummary, readTemporalMetricsReport, type TemporalDocumentServiceDb } from '../temporal-document-service';
import { readTemporalProductFacts } from '../temporal-product-reader';
import { readObservedShiftIntervals } from '../temporal-shift-reader';
import { readSaleDocumentaryUnits } from '../temporal-sale-unit-reader';
import { readReturnDocumentaryUnits } from '../temporal-return-unit-reader';
import { readReturnDocumentaryAmounts } from '../temporal-return-amount-reader';
import { readSelectedMoneySnapshots } from '../temporal-money-snapshot-reader';
import type { TemporalProductFact } from '../temporal-product-facts';
import { buildTemporalReportView } from '../temporal-report-view';
import { buildTemporalDocumentSummary } from '../temporal-document-summary';

vi.mock('../temporal-product-reader', () => ({ readTemporalProductFacts: vi.fn() }));
vi.mock('../temporal-shift-reader', () => ({ readObservedShiftIntervals: vi.fn() }));
vi.mock('../temporal-sale-unit-reader', () => ({ readSaleDocumentaryUnits: vi.fn() }));
vi.mock('../temporal-return-unit-reader', () => ({ readReturnDocumentaryUnits: vi.fn() }));
vi.mock('../temporal-return-amount-reader', () => ({ readReturnDocumentaryAmounts: vi.fn() }));
vi.mock('../temporal-money-snapshot-reader', () => ({ readSelectedMoneySnapshots: vi.fn() }));

const request = { start: '2026-12-01', endExclusive: '2026-12-03' };
const dt = (date: string) => new Date(date);
const fact = (kind: 'SALE' | 'RETURN', id: string, at: string): TemporalProductFact => ({
  kind, id, saleId: kind === 'SALE' ? id : 'old', dateSource: kind === 'SALE' ? 'costoVentaFecha' : 'createdAt',
  salePointOfSaleId: 'pv', at: dt(at),
});
const selected = [
  fact('SALE', 's1', '2026-12-01T15:00:00Z'),
  fact('RETURN', 'r1', '2026-12-02T15:00:00Z'),
];
const candidates = [
  fact('SALE', 'before', '2026-12-01T04:59:59.999Z'), ...selected,
  fact('RETURN', 'after', '2026-12-03T05:00:00Z'),
];
function fixture() {
  const tx = { tenant: { findUnique: vi.fn().mockResolvedValue({ contabilidadTimezone: 'America/New_York' }) } };
  const transaction = vi.fn(async (callback: (value: typeof tx) => Promise<unknown>) => callback(tx));
  return { db: { $transaction: transaction } as unknown as TemporalDocumentServiceDb, tx, transaction };
}
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(readTemporalProductFacts).mockResolvedValue({ facts: candidates, unresolved: [], undatedSaleDocumentsTenantWide: 1 });
  vi.mocked(readObservedShiftIntervals).mockResolvedValue({ status: 'OBSERVED_INTERVALS', unresolved: [], points: [
    { pointOfSaleId: 'pv', milliseconds: 7200000, intervals: [
      { start: dt('2026-12-01T14:30Z'), endExclusive: dt('2026-12-01T15:30Z'), sources: [] },
      { start: dt('2026-12-02T14:30Z'), endExclusive: dt('2026-12-02T15:30Z'), sources: [] },
    ] },
  ] });
  vi.mocked(readSaleDocumentaryUnits).mockResolvedValue({ scope: 'SALE_DOCUMENTARY_UNITS_ONLY', unresolvedSources: [],
    units: [{ kind: 'SALE', id: 'sl', productId: 'p', unitId: 'piece', quantityBase: '6' }] });
  vi.mocked(readReturnDocumentaryUnits).mockResolvedValue({ scope: 'RETURN_DOCUMENTARY_UNITS_ONLY', unresolvedSources: [],
    units: [{ kind: 'RETURN', id: 'rl', productId: 'p', unitId: 'piece', quantityBase: '3' }] });
  vi.mocked(readReturnDocumentaryAmounts).mockResolvedValue({ scope: 'RETURN_DOCUMENTARY_AMOUNTS_ONLY', unresolvedSources: [],
    amounts: [{ kind: 'RETURN', id: 'r1', currency: 'CUP', amountMinor: '1000' }] });
  vi.mocked(readSelectedMoneySnapshots).mockResolvedValue({ documents: [
    { kind: 'SALE', id: 's1', snapshotId: 'snapshot-s1', status: 'AVAILABLE', reason: null,
      original: { currency: 'CUP', scale: 2, amountMinor: '2000' },
      functional: { currency: 'CUP', scale: 4, valueMinor: { numerator: '200000', denominator: '1' }, reason: null },
      components: { merchandiseSubtotalMinor: '2100', merchandiseNetMinor: '2000', combinedDiscountMinor: '100',
        taxMinor: '0', transportMinor: '0', otherNetMinor: '0' }, states: { original: 'ACCREDITED', components: 'ACCREDITED', functional: 'ACCREDITED' } },
    { kind: 'RETURN', id: 'r1', snapshotId: null, status: 'MISSING', reason: 'NO_EVIDENCE',
      original: { currency: null, scale: null, amountMinor: null },
      functional: { currency: null, scale: null, valueMinor: null, reason: 'NO_EVIDENCE' }, components: null,
      states: { original: 'NOT_AVAILABLE', components: 'NOT_APPLICABLE', functional: 'NOT_AVAILABLE' } },
  ] });
});
describe('readTemporalMetricsReport', () => {
  it('reads all selected document projections within one snapshot and composes only civil facts', async () => {
    const { db, tx, transaction } = fixture();
    const report = await readTemporalMetricsReport(db, 'tenant', request);
    expect(transaction).toHaveBeenCalledTimes(1);
    expect(transaction).toHaveBeenCalledWith(expect.any(Function), { isolationLevel: 'RepeatableRead' });
    for (const reader of [readSaleDocumentaryUnits, readReturnDocumentaryUnits, readReturnDocumentaryAmounts, readSelectedMoneySnapshots]) {
      expect(reader).toHaveBeenCalledWith(tx, 'tenant', selected);
    }
    expect(report.documents.saleDocuments.total).toBe(1);
    expect(report.documents.returnDocuments.total).toBe(1);
    expect(report.documents.diagnostics.undatedSaleDocumentsTenantWide).toBe(1);
    expect(report.units.groups[0].netUnits).toBe('3');
    expect(report.money.amounts.currencies[0]).toMatchObject({ minorScale: 2, returnsMinor: '1000', salesMinor: '2000', netMinor: '1000' });
    expect(report.money.functional.currencies[0]).toMatchObject({ salesMinor: { numerator: '200000', denominator: '1' },
      returnsMinor: null, netMinor: null });
    expect(report.money.componentDocuments[0]).toMatchObject({ id: 's1', currency: 'CUP', scale: 2,
      components: { merchandiseNetMinor: '2000', combinedDiscountMinor: '100' } });
    expect(report.money.functional.amount).toBeNull();
    expect(report.money.historicalEvidence).toMatchObject({
      periodCoverage: 'NOT_CERTIFIED',
      byKind: [
        { kind: 'SALE', selectedDocuments: 1, original: { ACCREDITED: 1 }, functional: { ACCREDITED: 1 } },
        { kind: 'RETURN', selectedDocuments: 1, original: { ACCREDITED: 1 }, functional: { NOT_AVAILABLE: 1 },
          sources: { LEGACY_RETURN_EXPLICIT: 1 } },
      ],
      undatedSales: { scope: 'TENANT_WIDE_NOT_CIVIL_PERIOD', count: 1 },
      unresolvedCandidates: { scope: 'QUERY_ENVELOPE_NOT_CIVIL_PERIOD', count: 0 },
    });
    expect(report.observedDaySales.points[0].average).toEqual({ numerator: 1, denominator: 2 });
    expect(report.observedDaySales.points[0].days[1].saleDocuments).toBe(0);
    expect(JSON.parse(JSON.stringify(report))).toEqual(report);
  });
  it('leaves selected historical sale and its valuation N/D while exact original legacy return remains', async () => {
    const { db } = fixture();
    vi.mocked(readSelectedMoneySnapshots).mockResolvedValue({ documents: [] });
    const report = await readTemporalMetricsReport(db, 'tenant', request);
    expect(report.money.amounts.currencies[0]).toMatchObject({ returnsMinor: '1000', salesMinor: null, netMinor: null });
    expect(report.money.functional.currencies).toEqual([]);
    expect(report.money.functional.coverage).toBe('INCOMPLETE');
  });
  it('rejects malformed range before projection queries, without fallback', async () => {
    const { db } = fixture();
    await expect(readTemporalMetricsReport(db, 'tenant', { ...request, endExclusive: request.start })).rejects.toThrow();
    expect(readSaleDocumentaryUnits).not.toHaveBeenCalled();
    expect(readReturnDocumentaryUnits).not.toHaveBeenCalled();
    expect(readReturnDocumentaryAmounts).not.toHaveBeenCalled();
    expect(readSelectedMoneySnapshots).not.toHaveBeenCalled();
  });
});

describe('aggregate temporal report view', () => {
  it('preserves observed counts, exact values and unknown functional net without exposing document detail', async () => {
    const view = buildTemporalReportView(await readTemporalMetricsReport(fixture().db, 'tenant', request));
    expect(view.range).toEqual({ ...request, timeZone: 'America/New_York' });
    expect(view.documents.saleDocuments.total).toBe(1);
    expect(view.documents.returnDocuments.total).toBe(1);
    expect(view.observedShifts.coverage).toBe('NOT_CERTIFIED');
    expect(view.observedDaySales.points[0].average).toEqual({ numerator: 1, denominator: 2 });
    expect(view.units.groups[0]).toMatchObject({ productId: 'p', unitId: 'piece', netUnits: '3' });
    expect(view.money.original.currencies[0]).toMatchObject({ minorScale: 2, netMinor: '1000' });
    expect(view.money.original.ticketsByCurrency[0].ticket).toEqual({ numeratorMinor: '2000', denominator: 1 });
    expect(view.money.functional.currencies[0]).toMatchObject({ salesMinor: { numerator: '200000', denominator: '1' }, netMinor: null });
    expect(view.money.periodCoverage).toBe('NOT_CERTIFIED');
    const serialized = JSON.stringify(view);
    expect(JSON.parse(serialized)).toEqual(view);
    for (const detail of ['"s1"', '"r1"', '"sl"', '"rl"', 'snapshot-s1', 'merchandiseNetMinor', 'componentDocuments']) {
      expect(serialized).not.toContain(detail);
    }
  });

  it('labels diagnostics separately and never converts missing monetary evidence to zero', async () => {
    vi.mocked(readTemporalProductFacts).mockResolvedValue({ facts: selected, undatedSaleDocumentsTenantWide: 7,
      unresolved: [{ kind: 'SALE', id: 'unresolved-document', saleId: 'secret-sale', reason: 'MISSING_OR_INVALID_INSTANT' }] });
    vi.mocked(readSelectedMoneySnapshots).mockResolvedValue({ documents: [] });
    const view = buildTemporalReportView(await readTemporalMetricsReport(fixture().db, 'tenant', request));
    expect(view.documents.diagnostics).toEqual({
      undatedSales: { scope: 'TENANT_WIDE_NOT_CIVIL_PERIOD', count: 7 },
      unresolvedCandidates: { scope: 'QUERY_ENVELOPE_NOT_CIVIL_PERIOD', count: 1 },
    });
    expect(view.money.original.coverage).toBe('INCOMPLETE');
    expect(view.money.original.currencies[0]).toMatchObject({ salesMinor: null, returnsMinor: '1000', netMinor: null });
    expect(view.money.functional.coverage).toBe('INCOMPLETE');
    expect(JSON.stringify(view)).not.toContain('unresolved-document');
    expect(JSON.stringify(view)).not.toContain('secret-sale');
  });

  it('does not combine incompatible historical product units or original currencies', async () => {
    vi.mocked(readReturnDocumentaryUnits).mockResolvedValue({ scope: 'RETURN_DOCUMENTARY_UNITS_ONLY', unresolvedSources: [],
      units: [{ kind: 'RETURN', id: 'rl', productId: 'p', unitId: 'kg', quantityBase: '3' }] });
    vi.mocked(readReturnDocumentaryAmounts).mockResolvedValue({ scope: 'RETURN_DOCUMENTARY_AMOUNTS_ONLY', unresolvedSources: [],
      amounts: [{ kind: 'RETURN', id: 'r1', currency: 'USD', amountMinor: '1000' }] });
    const view = buildTemporalReportView(await readTemporalMetricsReport(fixture().db, 'tenant', request));
    expect(view.units.groups).toMatchObject([
      { unitId: 'kg', soldUnits: '0', returnedUnits: '3' }, { unitId: 'piece', soldUnits: '6', returnedUnits: '0' },
    ]);
    expect(view.money.original.currencies).toMatchObject([
      { currency: 'CUP', salesMinor: '2000', returnsMinor: '0' }, { currency: 'USD', salesMinor: '0', returnsMinor: '1000' },
    ]);
    expect(view.money.functional.amount).toBeNull();
  });

  it('keeps absent documents distinct from unknown opening and no observations', async () => {
    vi.mocked(readTemporalProductFacts).mockResolvedValue({ facts: [], unresolved: [], undatedSaleDocumentsTenantWide: 0 });
    vi.mocked(readObservedShiftIntervals).mockResolvedValue({ status: 'UNKNOWN', points: [], unresolved: [] });
    vi.mocked(readSaleDocumentaryUnits).mockResolvedValue({ scope: 'SALE_DOCUMENTARY_UNITS_ONLY', units: [], unresolvedSources: [] });
    vi.mocked(readReturnDocumentaryUnits).mockResolvedValue({ scope: 'RETURN_DOCUMENTARY_UNITS_ONLY', units: [], unresolvedSources: [] });
    vi.mocked(readReturnDocumentaryAmounts).mockResolvedValue({ scope: 'RETURN_DOCUMENTARY_AMOUNTS_ONLY', amounts: [], unresolvedSources: [] });
    vi.mocked(readSelectedMoneySnapshots).mockResolvedValue({ documents: [] });
    const view = buildTemporalReportView(await readTemporalMetricsReport(fixture().db, 'tenant', request));
    expect(view.documents.saleDocuments.total).toBe(0);
    expect(view.money.original.coverage).toBe('NO_DOCUMENTS');
    expect(view.units.coverage).toBe('NO_DOCUMENTS');
    expect(view.observedShifts.status).toBe('UNKNOWN');
    expect(view.observedDaySales.points).toEqual([]);
    expect(view.observedDaySales.coverage).toBe('NOT_CERTIFIED');
  });
});


describe('documentary temporal summary', () => {
  it('presents only civil dates, document counts and accredited monetary aggregates', async () => {
    const report = await readTemporalMetricsReport(fixture().db, 'tenant', request);
    const summary = buildTemporalDocumentSummary(report);
    expect(summary.range).toEqual({ ...request, timeZone: 'America/New_York' });
    expect(summary.documents).toEqual({
      saleCount: 1, returnCount: 1, dayScope: 'OBSERVED_DATES_ONLY',
      saleDays: [{ date: '2026-12-01', count: 1 }],
      returnDays: [{ date: '2026-12-02', count: 1 }],
    });
    expect(Object.keys(summary)).toEqual(['range', 'documents', 'money']);
    expect(summary.money.original.currencies).toEqual([
      { currency: 'CUP', minorScale: 2, salesMinor: '2000', returnsMinor: '1000', netMinor: '1000' },
    ]);
    expect(summary.money.functional.currencies[0]).toMatchObject({
      currency: 'CUP', minorScale: 4, salesMinor: { numerator: '200000', denominator: '1' },
      returnsMinor: null, netMinor: null,
    });
    expect(summary.money.periodCoverage).toBe('NOT_CERTIFIED');
    expect(JSON.parse(JSON.stringify(summary))).toEqual(summary);
  });

  it('distinguishes unknown sale amounts and separate original currencies', async () => {
    vi.mocked(readReturnDocumentaryAmounts).mockResolvedValue({ scope: 'RETURN_DOCUMENTARY_AMOUNTS_ONLY',
      unresolvedSources: [], amounts: [{ kind: 'RETURN', id: 'r1', currency: 'USD', amountMinor: '0' }] });
    vi.mocked(readSelectedMoneySnapshots).mockResolvedValue({ documents: [] });
    const summary = buildTemporalDocumentSummary(await readTemporalMetricsReport(fixture().db, 'tenant', request));
    expect(summary.money.original).toEqual({ coverage: 'INCOMPLETE',
      currencies: [{ currency: 'USD', minorScale: 2, salesMinor: null, returnsMinor: '0', netMinor: null }] });
    expect(summary.money.functional).toEqual({ coverage: 'INCOMPLETE', currencies: [] });
  });

  it('does not treat a period without observed documents as a certified zero total', async () => {
    vi.mocked(readTemporalProductFacts).mockResolvedValue({ facts: [], unresolved: [], undatedSaleDocumentsTenantWide: 0 });
    vi.mocked(readSelectedMoneySnapshots).mockResolvedValue({ documents: [] });
    const summary = buildTemporalDocumentSummary(await readTemporalMetricsReport(fixture().db, 'tenant', request));
    expect(summary.documents).toEqual({ saleCount: 0, returnCount: 0, dayScope: 'OBSERVED_DATES_ONLY',
      saleDays: [], returnDays: [] });
    expect(summary.money.original).toEqual({ coverage: 'NO_DOCUMENTS', currencies: [] });
    expect(summary.money.functional).toEqual({ coverage: 'NO_DOCUMENTS', currencies: [] });
    expect(summary.money.periodCoverage).toBe('NOT_CERTIFIED');
  });
});


describe('readTemporalDocumentSummary', () => {
  it('composes the civil documentary summary in one read snapshot without granular report queries', async () => {
    const { db, tx, transaction } = fixture();
    const summary = await readTemporalDocumentSummary(db, 'tenant', request);
    expect(transaction).toHaveBeenCalledTimes(1);
    expect(transaction).toHaveBeenCalledWith(expect.any(Function), { isolationLevel: 'RepeatableRead' });
    expect(readReturnDocumentaryAmounts).toHaveBeenCalledWith(tx, 'tenant', selected);
    expect(readSelectedMoneySnapshots).toHaveBeenCalledWith(tx, 'tenant', selected);
    expect(readSaleDocumentaryUnits).not.toHaveBeenCalled();
    expect(readReturnDocumentaryUnits).not.toHaveBeenCalled();
    expect(readObservedShiftIntervals).not.toHaveBeenCalled();
    expect(summary.documents).toMatchObject({ saleCount: 1, returnCount: 1 });
    expect(summary.money.original.currencies[0]).toMatchObject({ salesMinor: '2000', returnsMinor: '1000' });
    expect(summary.money.functional.currencies[0].netMinor).toBeNull();
  });
  it('rejects an invalid civil interval without querying documentary amounts', async () => {
    const { db } = fixture();
    await expect(readTemporalDocumentSummary(db, 'tenant', { ...request, endExclusive: request.start })).rejects.toThrow();
    expect(readTemporalProductFacts).not.toHaveBeenCalled();
    expect(readSelectedMoneySnapshots).not.toHaveBeenCalled();
    expect(readReturnDocumentaryAmounts).not.toHaveBeenCalled();
  });
});
