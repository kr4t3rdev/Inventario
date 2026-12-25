export interface InventoryFactLocation {
  productId: string;
  locationType: string;
  locationId: string;
}

interface PhysicalInventoryRow extends InventoryFactLocation {
  physical: number;
}
interface ObservedInventoryRow extends PhysicalInventoryRow {
  reserved: number;
  available: number;
}

function sameLocation(expected: InventoryFactLocation, row: InventoryFactLocation) {
  return expected.productId === row.productId && expected.locationType === row.locationType
    && expected.locationId === row.locationId;
}

function isStockQuantity(value: number) {
  return Number.isSafeInteger(value) && value >= 0;
}

function projectObserved(location: InventoryFactLocation, row: ObservedInventoryRow | null) {
  const unavailable = { physical: null, reserved: null, available: null };
  if (!row) return { status: 'MISSING_ROW' as const, ...unavailable };
  if (!sameLocation(location, row)) return { status: 'SOURCE_MISMATCH' as const, ...unavailable };
  if (!isStockQuantity(row.physical)) return { status: 'INVALID_PHYSICAL' as const, ...unavailable };
  if (!isStockQuantity(row.reserved) || !isStockQuantity(row.available)
    || row.reserved > row.physical || row.physical - row.reserved !== row.available) {
    return { status: 'INCONSISTENT_RESERVATION' as const, ...unavailable, physical: row.physical };
  }
  return { status: 'OBSERVED' as const, physical: row.physical, reserved: row.reserved, available: row.available };
}

function projectHistorical(location: InventoryFactLocation, row: PhysicalInventoryRow | null, validCutoff: boolean) {
  const unavailable = { physical: null, reserved: null, available: null };
  if (!validCutoff) return { status: 'INVALID_CUTOFF' as const, ...unavailable };
  if (!row) return { status: 'NO_VERIFIED_ROW' as const, ...unavailable };
  if (!sameLocation(location, row)) return { status: 'SOURCE_MISMATCH' as const, ...unavailable };
  if (!isStockQuantity(row.physical)) return { status: 'INVALID_PHYSICAL' as const, ...unavailable };
  return { status: 'VERIFIED_PHYSICAL' as const, ...unavailable, physical: row.physical };
}

/**
 * Proyecta valores crudos de stock por producto y ubicación padre.
 * La entrada histórica solo puede proceder de una lectura acreditada al corte
 * exclusivo en la misma instantánea. El proyector no verifica la cobertura del
 * kardex, no reconstruye UOM históricas, ni certifica reservas/disponibilidad.
 */
export function projectTemporalInventoryFacts(
  location: InventoryFactLocation,
  observedAt: Date,
  observed: ObservedInventoryRow | null,
  cutoffExclusive: Date,
  verifiedPhysical: PhysicalInventoryRow | null,
) {
  const cutoff = cutoffExclusive.getTime();
  const validCutoff = Number.isFinite(cutoff) && cutoff <= observedAt.getTime();

  return {
    location: { productId: location.productId, locationType: location.locationType, locationId: location.locationId },
    current: { observedAt: observedAt.toISOString(), ...projectObserved(location, observed) },
    historical: {
      cutoffExclusive: Number.isFinite(cutoff) ? cutoffExclusive.toISOString() : null,
      ...projectHistorical(location, verifiedPhysical, validCutoff),
    },
  };
}
