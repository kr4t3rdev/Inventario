import { describe, expect, it } from 'vitest';
import { projectDocumentaryRateRecord, type DocumentaryRateRecord } from '../temporal-document-rate-record';
import { valueDocumentaryAmount } from '../temporal-document-fx';

const instant = (value: string) => new Date(value);
const event = { kind: 'SALE' as const, id: 'sale1', originalCurrency: 'USD', functionalCurrency: 'CUP',
  documentEffectiveAt: instant('2026-12-01T12:00:00Z') };
const record = (patch: Partial<DocumentaryRateRecord> = {}): DocumentaryRateRecord => ({
  source: 'DOCUMENTARY_FX_SNAPSHOT_V1', documentKind: 'SALE', documentId: 'sale1',
  originalCurrency: 'USD', functionalCurrency: 'CUP', rateDecimal: '4.1250000000',
  rateEffectiveAt: instant('2026-11-30T00:00:00Z'), rateRecordedAt: instant('2026-11-30T01:00:00Z'),
  capturedAt: instant('2026-12-01T12:00:00Z'), rateSourceRef: 'rate-2026-11-30', ...patch,
});
describe('projectDocumentaryRateRecord', () => {
  it('retains exact Decimal value as reduced ratio and preserves independent timestamps', () => {
    const row = record();
    const result = projectDocumentaryRateRecord(event, row);
    expect(result.status).toBe('ACCREDITED');
    expect(result.evidence).toMatchObject({ rateNumerator: '33', rateDenominator: '8',
      rateEffectiveAt: row.rateEffectiveAt, evidenceRef: row.rateSourceRef });
    expect(result.rateRecordedAt).toEqual(row.rateRecordedAt);
    expect(result.capturedAt).toEqual(row.capturedAt);
    expect(valueDocumentaryAmount({ ...event, amountMinor: '100', originalMinorScale: 2,
      functionalMinorScale: 4, evidence: result.evidence })).toMatchObject({
      status: 'VALUED', valueMinor: { numerator: '41250', denominator: '1' },
    });
  });
  it('keeps all source Decimal precision without Number conversion', () => {
    const result = projectDocumentaryRateRecord(event, record({ rateDecimal: '12345678901234567890.000000000000000000000000000001' }));
    expect(result.evidence).toMatchObject({
      rateNumerator: '12345678901234567890000000000000000000000000000001',
      rateDenominator: '1000000000000000000000000000000',
    });
  });
  it('does not accept rates merely backdated to before an operation', () => {
    expect(projectDocumentaryRateRecord(event, record({ rateRecordedAt: instant('2026-12-01T12:00:00.001Z') })))
      .toMatchObject({ status: 'NOT_AVAILABLE', reason: 'RATE_NOT_AVAILABLE_AT_DOCUMENT', evidence: null });
    expect(projectDocumentaryRateRecord(event, record({ rateEffectiveAt: instant('2026-12-02T00:00Z') })))
      .toMatchObject({ status: 'NOT_AVAILABLE', reason: 'RATE_NOT_AVAILABLE_AT_DOCUMENT', evidence: null });
  });
  it('allows later historical capture but never antedates it to before the original document', () => {
    const later = instant('2026-12-25T00:00Z');
    expect(projectDocumentaryRateRecord(event, record({ capturedAt: later }))).toMatchObject({ status: 'ACCREDITED', capturedAt: later });
    expect(projectDocumentaryRateRecord(event, record({ capturedAt: instant('2026-11-25T00:00Z') })))
      .toMatchObject({ status: 'CONFLICT', reason: 'INVALID_CAPTURE_CHRONOLOGY', evidence: null });
  });
  it('rejects payment, current catalog, wrong original document or inverse pair', () => {
    for (const row of [
      record({ source: 'PAYMENT_RECONCILIATION' }), record({ source: 'CURRENT_CATALOG' }),
      record({ documentKind: 'RETURN' }), record({ documentId: 'different' }),
      record({ originalCurrency: 'CUP', functionalCurrency: 'USD' }), record({ rateSourceRef: '' }),
    ]) expect(projectDocumentaryRateRecord(event, row).evidence).toBeNull();
  });
  it('does not fabricate evidence when rate, date, or exact Decimal representation is unavailable', () => {
    expect(projectDocumentaryRateRecord(event, null)).toMatchObject({ status: 'NOT_AVAILABLE', evidence: null });
    for (const rateDecimal of ['0', '-1', '1e-3', '1.0000000000000000000000000000001']) {
      expect(projectDocumentaryRateRecord(event, record({ rateDecimal })).evidence).toBeNull();
    }
    expect(projectDocumentaryRateRecord(event, record({ rateRecordedAt: null })).evidence).toBeNull();
  });
});
