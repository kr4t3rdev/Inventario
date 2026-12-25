type UnitFactKind = 'SALE' | 'RETURN';

export interface DocumentaryUnitFact {
  kind: UnitFactKind;
  id: string;
  productId: string | null;
  /** Historically evidenced compatible unit identity after normalization. */
  unitId: string | null;
  /** Exact normalized nonnegative inventory quantity; no conversion here. */
  quantityBase: string | null;
}

interface UnresolvedUnit {
  kind: UnitFactKind;
  id: string;
  productId: string | null;
  unitId: string | null;
  reason: 'MISSING_PRODUCT' | 'MISSING_HISTORICAL_UNIT' | 'MISSING_OR_INVALID_QUANTITY';
}

interface UnitGroup {
  productId: string;
  unitId: string;
  totals: Record<UnitFactKind, { known: bigint; incomplete: boolean }>;
}

function evidencedId(value: string | null): string | null {
  return value && value.trim() === value ? value : null;
}

/**
 * Sums only already-normalized historical quantities with matching product
 * and unit identities. No unit conversion, catalog lookup or global quantity.
 * Unknown attribution may affect a group's corresponding total.
 */
export function summarizeDocumentaryUnits(facts: readonly DocumentaryUnitFact[]) {
  const byGroup = new Map<string, UnitGroup>();
  const unknownProducts = new Set<UnitFactKind>();
  const unknownUnits = new Map<string, Set<UnitFactKind>>();
  const unresolved: UnresolvedUnit[] = [];
  const seen = new Set<string>();

  for (const fact of facts) {
    const { kind, id, quantityBase } = fact;
    const identity = kind + ':' + id;
    if (seen.has(identity)) throw new RangeError('Línea de unidades duplicada');
    seen.add(identity);

    const productId = evidencedId(fact.productId);
    const unitId = evidencedId(fact.unitId);
    if (productId === null) {
      unknownProducts.add(kind);
      unresolved.push({ kind, id, productId, unitId, reason: 'MISSING_PRODUCT' });
      continue;
    }
    if (unitId === null) {
      const kinds = unknownUnits.get(productId) ?? new Set<UnitFactKind>();
      kinds.add(kind);
      unknownUnits.set(productId, kinds);
      unresolved.push({ kind, id, productId, unitId, reason: 'MISSING_HISTORICAL_UNIT' });
      continue;
    }

    const key = JSON.stringify([productId, unitId]);
    const group = byGroup.get(key) ?? {
      productId, unitId,
      totals: {
        SALE: { known: BigInt(0), incomplete: false },
        RETURN: { known: BigInt(0), incomplete: false },
      },
    };
    byGroup.set(key, group);
    if (quantityBase === null || !/^(0|[1-9]\d*)$/.test(quantityBase)) {
      group.totals[kind].incomplete = true;
      unresolved.push({ kind, id, productId, unitId, reason: 'MISSING_OR_INVALID_QUANTITY' });
      continue;
    }
    group.totals[kind].known += BigInt(quantityBase);
  }

  const groups = [...byGroup.values()]
    .sort((a, b) => a.productId.localeCompare(b.productId) || a.unitId.localeCompare(b.unitId))
    .map(({ productId, unitId, totals }) => {
      const complete = (kind: UnitFactKind) =>
        !totals[kind].incomplete && !unknownProducts.has(kind) && !unknownUnits.get(productId)?.has(kind);
      const soldComplete = complete('SALE');
      const returnedComplete = complete('RETURN');
      const knownSoldUnits = totals.SALE.known.toString();
      const knownReturnedUnits = totals.RETURN.known.toString();
      return {
        productId, unitId, knownSoldUnits, knownReturnedUnits,
        soldUnits: soldComplete ? knownSoldUnits : null,
        returnedUnits: returnedComplete ? knownReturnedUnits : null,
        netUnits: soldComplete && returnedComplete
          ? (totals.SALE.known - totals.RETURN.known).toString() : null,
      };
    });
  return {
    coverage: !facts.length ? 'NO_DOCUMENTS' as const
      : unresolved.length ? 'INCOMPLETE' as const : 'COMPLETE' as const,
    groups,
    unresolved,
  };
}
