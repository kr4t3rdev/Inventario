import { describe, expect, it } from 'vitest';
import { parseTemporalReportRequest } from '../temporal-report-request';

describe('civil temporal report request', () => {
  it('accepts exact civil labels and projects only the two request dates', () => {
    const input = { start: '2024-02-29', endExclusive: '2024-03-01' };
    expect(parseTemporalReportRequest(input)).toEqual(input);
    expect(parseTemporalReportRequest(input)).not.toBe(input);
  });

  it.each([
    { start: '2026-01-01', endExclusive: '2027-01-01' },
    { start: '2024-02-29', endExclusive: '2025-02-28' },
    { start: '2026-03-08', endExclusive: '2026-03-09' },
    { start: '2026-11-01', endExclusive: '2026-11-02' },
  ])('accepts inclusive 365-day limit and DST-adjacent civil labels: %o', (input) => {
    expect(parseTemporalReportRequest(input)).toEqual(input);
  });

  it.each([
    { start: '2024-01-01', endExclusive: '2025-01-01' },
    { start: '2026-01-01', endExclusive: '2027-01-02' },
    { start: '2026-01-01', endExclusive: '2026-01-01' },
    { start: '2026-01-02', endExclusive: '2026-01-01' },
    { start: '2026-02-29', endExclusive: '2026-03-02' },
    { start: '2024-04-31', endExclusive: '2024-05-02' },
    { start: '0000-01-01', endExclusive: '0001-01-01' },
    { start: '2026-1-01', endExclusive: '2026-01-02' },
    { start: '2026-01-01T00:00:00Z', endExclusive: '2026-01-02' },
    { start: ' 2026-01-01', endExclusive: '2026-01-02' },
    { start: '2026-01-01', endExclusive: '2026-13-01' },
  ])('rejects invalid civil dates or range: %o', (input) => {
    expect(() => parseTemporalReportRequest(input)).toThrow(RangeError);
  });

  it.each([
    null, [], '2026-01-01', {},
    { start: '2026-01-01' }, { endExclusive: '2026-01-02' },
    { start: 20260101, endExclusive: '2026-01-02' },
    { start: '2026-01-01', endExclusive: '2026-01-02', timeZone: 'UTC' },
    { start: '2026-01-01', endExclusive: '2026-01-02', tenantId: 'tenant' },
    { start: '2026-01-01', endExclusive: '2026-01-02', pointOfSaleId: 'point' },
  ])('rejects malformed input or fields outside the supported request: %o', (input) => {
    expect(() => parseTemporalReportRequest(input)).toThrow(RangeError);
  });
});
