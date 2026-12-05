import { describe, expect, it } from 'vitest';

import { deriveBankBalanceAtCutoff } from './bank-balance-at-cutoff';

const evidence = {
  currency: 'CUP',
  opening: { at: new Date('2026-11-01T00:00:00Z'), amount: '100.10' },
  cutoff: new Date('2026-12-01T05:00:00Z'),
  control: { at: new Date('2026-12-03T00:00:00Z'), amount: '120.30' },
  movements: [
    { id: 'nov', at: new Date('2026-12-01T04:59:59.999Z'), delta: '-9.80', currency: 'CUP' },
    { id: 'dec', at: new Date('2026-12-01T05:00:00Z'), delta: '30.00', currency: 'CUP' },
  ],
};

describe('deriveBankBalanceAtCutoff', () => {
  it('excludes movements on or after the start of December in accounting time', () => {
    expect(deriveBankBalanceAtCutoff(evidence)).toBe('90.3');
  });

  it('rejects movements that do not reconcile to the independent control balance', () => {
    expect(() => deriveBankBalanceAtCutoff({
      ...evidence, movements: evidence.movements.slice(0, 1),
    })).toThrow('saldo de control');
  });

  it('rejects duplicated movements and amounts in another currency', () => {
    const [first, second] = evidence.movements;
    expect(() => deriveBankBalanceAtCutoff({
      ...evidence, movements: [first, { ...second, id: first.id }],
    })).toThrow('Movimiento bancario');
    expect(() => deriveBankBalanceAtCutoff({
      ...evidence, movements: [first, { ...second, currency: 'USD' }],
    })).toThrow('Movimiento bancario');
  });

  it('rejects a cutoff outside the verified range', () => {
    expect(() => deriveBankBalanceAtCutoff({
      ...evidence, cutoff: new Date('2026-10-31T00:00:00Z'),
    })).toThrow('intervalo');
  });
});
