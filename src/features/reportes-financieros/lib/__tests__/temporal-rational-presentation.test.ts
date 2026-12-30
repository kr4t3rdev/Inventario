import { describe, expect, it } from 'vitest';
import { sumExactMinorRationals, presentExactMinorRational } from '../temporal-rational-presentation';

describe('exact rational presentation', () => {
  it('sums ratios before rounding, conserving three recurring fractions', () => {
    const one = { numerator: '100', denominator: '3' };
    const total = sumExactMinorRationals([one, one, one]);
    expect(total).toEqual({ numerator: '100', denominator: '1' });
    expect(presentExactMinorRational(total, 4)).toBe('0.0100');
    expect(presentExactMinorRational(one, 4)).toBe('0.0033');
  });
  it('rounds half up symmetrically exactly once at chosen display scale', () => {
    expect(presentExactMinorRational({ numerator: '41250', denominator: '1' }, 4, 2)).toBe('4.13');
    expect(presentExactMinorRational({ numerator: '-50', denominator: '1' }, 4, 2)).toBe('-0.01');
    expect(presentExactMinorRational({ numerator: '-1', denominator: '3' }, 4, 2)).toBe('0.00');
    expect(presentExactMinorRational({ numerator: '1', denominator: '2' }, 2)).toBe('0.01');
  });
  it('does not chain previous rounded displays or convert exact results to Number', () => {
    const value = { numerator: '1004999', denominator: '1000' };
    expect(presentExactMinorRational(value, 4)).toBe('0.1005');
    expect(presentExactMinorRational(value, 4, 3)).toBe('0.100');
    expect(presentExactMinorRational({ numerator: '900719925474099300000', denominator: '1' }, 2)).toBe('9007199254740993000.00');
  });
  it('nets signed ratios exactly, including zero and return-only negative values', () => {
    const total = sumExactMinorRationals([{ numerator: '1', denominator: '3' }, { numerator: '-5', denominator: '6' }]);
    expect(total).toEqual({ numerator: '-1', denominator: '2' });
    expect(presentExactMinorRational(total, 0)).toBe('-1');
    expect(sumExactMinorRationals([])).toEqual({ numerator: '0', denominator: '1' });
  });
  it('rejects malformed evidence and unsupported scale rather than rounding it to zero', () => {
    expect(() => sumExactMinorRationals([{ numerator: '1.5', denominator: '1' }])).toThrow(RangeError);
    expect(() => presentExactMinorRational({ numerator: '1', denominator: '0' }, 2)).toThrow(RangeError);
    expect(() => presentExactMinorRational({ numerator: '1', denominator: '1' }, 19)).toThrow(RangeError);
  });
});
