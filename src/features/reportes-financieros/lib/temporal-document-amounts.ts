type DocumentaryKind = 'SALE' | 'RETURN';

export interface DocumentaryAmountFact {
  kind: DocumentaryKind;
  id: string;
  /** Original currency from verified documentary evidence. */
  currency: string | null;
  /** Already-net documentary amount in that currency's exact minor units. */
  amountMinor: string | null;
}

interface UnresolvedAmount {
  kind: DocumentaryKind;
  id: string;
  currency: string | null;
  reason: 'MISSING_CURRENCY' | 'MISSING_OR_INVALID_AMOUNT';
}

interface KindAmount {
  known: bigint;
  incomplete: boolean;
}

type CurrencyAmounts = Record<DocumentaryKind, KindAmount>;

function emptyAmounts(): CurrencyAmounts {
  return {
    SALE: { known: BigInt(0), incomplete: false },
    RETURN: { known: BigInt(0), incomplete: false },
  };
}

/**
 * Exact arithmetic for already-selected and evidenced documentary amounts.
 * Does not infer original currency, monetary scale, price, discount, FX or
 * eligibility. Return magnitudes are nonnegative and subtracted only in net.
 * Known subtotals remain visibly distinct from totals that lack evidence.
 */
export function summarizeDocumentaryAmounts(facts: readonly DocumentaryAmountFact[]) {
  const byCurrency = new Map<string, CurrencyAmounts>();
  const unassignedKinds = new Set<DocumentaryKind>();
  const unresolved: UnresolvedAmount[] = [];
  const seen = new Set<string>();

  for (const { kind, id, currency, amountMinor } of facts) {
    const identity = kind + ':' + id;
    if (seen.has(identity)) throw new RangeError('Documento monetario duplicado');
    seen.add(identity);

    if (!currency || currency.trim() !== currency) {
      unassignedKinds.add(kind);
      unresolved.push({ kind, id, currency: null, reason: 'MISSING_CURRENCY' });
      continue;
    }
    const amounts = byCurrency.get(currency) ?? emptyAmounts();
    byCurrency.set(currency, amounts);
    if (amountMinor === null || !/^(0|[1-9]\d*)$/.test(amountMinor)) {
      amounts[kind].incomplete = true;
      unresolved.push({ kind, id, currency, reason: 'MISSING_OR_INVALID_AMOUNT' });
      continue;
    }
    amounts[kind].known += BigInt(amountMinor);
  }

  const currencies = [...byCurrency.entries()].sort(([a], [b]) => a.localeCompare(b))
    .map(([currency, amounts]) => {
      // A document without a currency could belong to any known currency;
      // its kind's total cannot claim complete evidence in any group.
      const salesComplete = !amounts.SALE.incomplete && !unassignedKinds.has('SALE');
      const returnsComplete = !amounts.RETURN.incomplete && !unassignedKinds.has('RETURN');
      const knownSalesMinor = amounts.SALE.known.toString();
      const knownReturnsMinor = amounts.RETURN.known.toString();
      return {
        currency, knownSalesMinor, knownReturnsMinor,
        salesMinor: salesComplete ? knownSalesMinor : null,
        returnsMinor: returnsComplete ? knownReturnsMinor : null,
        netMinor: salesComplete && returnsComplete
          ? (amounts.SALE.known - amounts.RETURN.known).toString() : null,
      };
    });

  return {
    coverage: !facts.length ? 'NO_DOCUMENTS' as const
      : unresolved.length ? 'INCOMPLETE' as const : 'COMPLETE' as const,
    currencies,
    unresolved,
  };
}
