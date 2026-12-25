import { describe, expect, it } from 'vitest';
import { projectTemporalInventoryFacts } from '../temporal-inventory-facts';

const observedAt = new Date('2026-12-25T16:00:00Z');
const cutoff = new Date('2026-12-01T05:00:00Z');
const location = { productId: 'sku1', locationType: 'punto_venta', locationId: 'pv1' };
const reading = { ...location, physical: 12, reserved: 3, available: 9 };

describe('temporal inventory facts', () => {
  it('keeps observed physical, reserved and available distinct from exclusive historical physical', () => {
    const result = projectTemporalInventoryFacts(location, observedAt, reading, cutoff, {
      ...location, physical: 8,
    });
    expect(result.current).toEqual({
      status: 'OBSERVED', observedAt: observedAt.toISOString(), physical: 12, reserved: 3, available: 9,
    });
    expect(result.historical).toEqual({
      status: 'VERIFIED_PHYSICAL', cutoffExclusive: cutoff.toISOString(), physical: 8, available: null, reserved: null,
    });
    expect(result.location).toEqual(location);
  });

  it('does not replace missing rows or uncertified history with zero or with an observed current quantity', () => {
    const result = projectTemporalInventoryFacts(location, observedAt, null, cutoff, null);
    expect(result.current).toMatchObject({ status: 'MISSING_ROW', physical: null, reserved: null, available: null });
    expect(result.historical).toMatchObject({ status: 'NO_VERIFIED_ROW', physical: null, reserved: null, available: null });
  });

  it('retains an explicitly recorded zero distinct from missing evidence', () => {
    const result = projectTemporalInventoryFacts(location, observedAt, {
      ...location, physical: 0, reserved: 0, available: 0,
    }, cutoff, { ...location, physical: 0 });
    expect(result.current).toMatchObject({ status: 'OBSERVED', physical: 0, reserved: 0, available: 0 });
    expect(result.historical).toMatchObject({ status: 'VERIFIED_PHYSICAL', physical: 0, reserved: null, available: null });
  });

  it('preserves observed physical but does not invent availability when reservation equation is inconsistent', () => {
    const result = projectTemporalInventoryFacts(location, observedAt, { ...reading, available: 12 }, cutoff, null);
    expect(result.current).toMatchObject({ status: 'INCONSISTENT_RESERVATION', physical: 12, reserved: null, available: null });
  });

  it('does not combine quantities for different products or locations', () => {
    const result = projectTemporalInventoryFacts(location, observedAt, { ...reading, locationId: 'pv2' }, cutoff,
      { ...location, productId: 'sku2', physical: 8 });
    expect(result.current).toMatchObject({ status: 'SOURCE_MISMATCH', physical: null, available: null });
    expect(result.historical).toMatchObject({ status: 'SOURCE_MISMATCH', physical: null });
  });

  it('does not credit invalid quantities or a future cutoff', () => {
    expect(projectTemporalInventoryFacts(location, observedAt, { ...reading, physical: -1 }, cutoff,
      { ...location, physical: 0.1 })).toMatchObject({
      current: { status: 'INVALID_PHYSICAL', physical: null },
      historical: { status: 'INVALID_PHYSICAL', physical: null },
    });
    expect(projectTemporalInventoryFacts(location, observedAt, reading, new Date('2026-12-26'), {
      ...location, physical: 8,
    }).historical).toMatchObject({ status: 'INVALID_CUTOFF', physical: null });
  });
});
