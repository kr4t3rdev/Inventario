import { describe, expect, it } from 'vitest';
import { buildTemporalCivilWindow } from '../temporal-civil-window';

const dt = (value: string) => new Date(value);
const day = (start: string, endExclusive: string, timeZone: string) =>
  buildTemporalCivilWindow({ start, endExclusive, timeZone });

describe('conservative temporal query window with exact civil filtering', () => {
  it('pads the UTC labels without pretending that these are the actual civil boundaries', () => {
    const window = day('2026-12-01', '2026-12-02', 'Pacific/Kiritimati');
    expect(window.queryRange).toEqual({
      start: dt('2026-11-30T00:00:00Z'), endExclusive: dt('2026-12-03T00:00:00Z'),
    });
    expect(window.containsInstant(dt('2026-11-30T09:59:59.999Z'))).toBe(false);
    expect(window.containsInstant(dt('2026-11-30T10:00:00Z'))).toBe(true);
    expect(window.containsInstant(dt('2026-12-01T10:00:00Z'))).toBe(false);
    const negative = day('2026-12-01', '2026-12-02', 'Etc/GMT+12');
    expect(negative.containsInstant(dt('2026-12-01T11:59:59.999Z'))).toBe(false);
    expect(negative.containsInstant(dt('2026-12-01T12:00:00Z'))).toBe(true);
    expect(negative.containsInstant(dt('2026-12-02T12:00:00Z'))).toBe(false);
  });

  it('respects fractional offsets and inclusive/exclusive civil boundaries', () => {
    const window = day('2026-12-01', '2026-12-02', 'Asia/Kathmandu');
    expect(window.containsInstant(dt('2026-11-30T18:14:59.999Z'))).toBe(false);
    expect(window.containsInstant(dt('2026-11-30T18:15:00Z'))).toBe(true);
    expect(window.containsInstant(dt('2026-12-01T18:14:59.999Z'))).toBe(true);
    expect(window.containsInstant(dt('2026-12-01T18:15:00Z'))).toBe(false);
    expect(window.containsCivilDate('2026-12-01')).toBe(true);
    expect(window.containsCivilDate('2026-12-02')).toBe(false);
  });

  it('includes 23h and 25h DST days by civil membership, not nominal elapsed day', () => {
    const spring = day('2026-03-08', '2026-03-09', 'America/New_York');
    expect(spring.containsInstant(dt('2026-03-08T05:00:00Z'))).toBe(true);
    expect(spring.containsInstant(dt('2026-03-09T03:59:59.999Z'))).toBe(true);
    expect(spring.containsInstant(dt('2026-03-09T04:00:00Z'))).toBe(false);
    const fall = day('2026-11-01', '2026-11-02', 'America/New_York');
    expect(fall.containsInstant(dt('2026-11-01T05:30:00Z'))).toBe(true);
    expect(fall.containsInstant(dt('2026-11-01T06:30:00Z'))).toBe(true);
    expect(fall.containsInstant(dt('2026-11-02T05:00:00Z'))).toBe(false);
  });

  it('does not fabricate a date skipped by a timezone offset change', () => {
    const skipped = day('2011-12-30', '2011-12-31', 'Pacific/Apia');
    expect(skipped.containsInstant(dt('2011-12-30T09:59:59.999Z'))).toBe(false);
    expect(skipped.containsInstant(dt('2011-12-30T10:00:00Z'))).toBe(false);
    const next = day('2011-12-31', '2012-01-01', 'Pacific/Apia');
    expect(next.containsInstant(dt('2011-12-30T10:00:00Z'))).toBe(true);
  });

  it('accepts the local start after a skipped midnight in Havana and no out-of-range events', () => {
    const window = day('2026-03-08', '2026-03-09', 'America/Havana');
    expect(window.containsInstant(dt('2026-03-08T04:59:59.999Z'))).toBe(false);
    expect(window.containsInstant(dt('2026-03-08T05:00:00Z'))).toBe(true);
    expect(window.containsInstant(dt('2026-03-09T04:00:00Z'))).toBe(false);
  });

  it('validates range and timezone, rejects malformed instants, ignores padded out-of-calendar dates', () => {
    expect(() => day('2026-02-30', '2026-03-01', 'UTC')).toThrow(RangeError);
    expect(() => day('2026-01-01', '2026-01-01', 'UTC')).toThrow(RangeError);
    expect(() => day('2026-01-01', '2026-01-02', '')).toThrow(RangeError);
    expect(() => day('2026-01-01', '2026-01-02', 'Bogus/Zone')).toThrow(RangeError);
    const early = day('0001-01-01', '0001-01-03', 'UTC');
    expect(early.containsInstant(dt('0000-12-31T23:59:59.999Z'))).toBe(false);
    expect(early.containsInstant(dt('0001-01-01T00:00:00Z'))).toBe(true);
    expect(() => early.containsInstant(dt('invalid'))).toThrow(RangeError);
  });
});
