import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readTemporalDocumentReport, type TemporalDocumentServiceDb } from '../temporal-document-service';
import { readTemporalProductFacts } from '../temporal-product-reader';
import { readObservedShiftIntervals } from '../temporal-shift-reader';

vi.mock('../temporal-product-reader', () => ({ readTemporalProductFacts: vi.fn() }));
vi.mock('../temporal-shift-reader', () => ({ readObservedShiftIntervals: vi.fn() }));

const request = { start: '2026-12-01', endExclusive: '2026-12-02' };
const tenantId = 'tenant';
const dt = (value: string) => new Date(value);

function fixture(zone: string | null = 'America/New_York') {
  const findUnique = vi.fn().mockResolvedValue(zone === null ? null : { contabilidadTimezone: zone });
  const tx = { tenant: { findUnique } };
  const transaction = vi.fn(async (callback: (value: typeof tx) => Promise<unknown>) => callback(tx));
  const db = { $transaction: transaction } as unknown as TemporalDocumentServiceDb;
  return { db, tx, transaction, findUnique };
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(readTemporalProductFacts).mockResolvedValue({
    facts: [{
      kind: 'SALE', id: 'before', saleId: 'before', dateSource: 'costoVentaFecha',
      at: dt('2026-12-01T04:59:59.999Z'), salePointOfSaleId: 'pv',
    }, {
      kind: 'SALE', id: 'in', saleId: 'in', dateSource: 'costoVentaFecha',
      at: dt('2026-12-01T05:00:00Z'), salePointOfSaleId: 'pv',
    }, {
      kind: 'RETURN', id: 'd', saleId: 'old', dateSource: 'createdAt',
      at: dt('2026-12-01T12:00:00Z'), salePointOfSaleId: 'pv',
    }], unresolved: [], undatedSaleDocumentsTenantWide: 7,
  });
  vi.mocked(readObservedShiftIntervals).mockResolvedValue({
    status: 'UNKNOWN', points: [], unresolved: [],
  });
});

describe('readTemporalDocumentReport', () => {
  it('reads tenant accounting timezone and both candidate readers in one consistent transaction', async () => {
    const { db, tx, transaction, findUnique } = fixture();
    const report = await readTemporalDocumentReport(db, tenantId, request);
    expect(transaction).toHaveBeenCalledTimes(1);
    expect(transaction).toHaveBeenCalledWith(expect.any(Function), { isolationLevel: 'RepeatableRead' });
    expect(findUnique).toHaveBeenCalledWith({ where: { tenantId }, select: { contabilidadTimezone: true } });
    const envelope = { start: dt('2026-11-30T00:00:00Z'), endExclusive: dt('2026-12-03T00:00:00Z') };
    expect(readTemporalProductFacts).toHaveBeenCalledWith(tx, tenantId, envelope);
    expect(readObservedShiftIntervals).toHaveBeenCalledWith(tx, tenantId, envelope);
    expect(report.range).toEqual({ ...request, timeZone: 'America/New_York' });
    expect(report.documents.saleDocuments.total).toBe(1);
    expect(report.documents.returnDocuments.total).toBe(1);
    expect(report.documents.diagnostics.undatedSaleDocumentsTenantWide).toBe(7);
    expect(report.observedShifts.status).toBe('UNKNOWN');
    expect(report.observedShifts.coverage).toBe('NOT_CERTIFIED');
  });

  it.each([null, '', 'Bogus/Zone'])('rejects unavailable accounting timezone %s rather than assuming a default', async (zone) => {
    const { db } = fixture(zone);
    await expect(readTemporalDocumentReport(db, tenantId, request)).rejects.toThrow();
    expect(readTemporalProductFacts).not.toHaveBeenCalled();
    expect(readObservedShiftIntervals).not.toHaveBeenCalled();
  });

  it('rejects a malformed civil range before reading documentary candidates', async () => {
    const { db } = fixture();
    await expect(readTemporalDocumentReport(db, tenantId, { ...request, endExclusive: request.start })).rejects.toThrow(RangeError);
    expect(readTemporalProductFacts).not.toHaveBeenCalled();
    expect(readObservedShiftIntervals).not.toHaveBeenCalled();
  });
});
