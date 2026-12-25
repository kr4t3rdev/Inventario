export interface ProductSaleSource {
  ventaId: string;
  estado: 'PEDIDO' | 'ENTREGADA' | 'FACTURADA' | 'ANULADA';
  deletedAt: Date | null;
  ventaPadreId: string | null;
  hasProductEvidence: boolean;
  costoVentaFecha: Date | null;
  puntoDeVentaId: string;
}

export interface ProductReturnSource {
  devolucionId: string;
  ventaId: string;
  estado: 'REGISTRADA' | 'ANULADA';
  createdAt: Date | null;
}

type FactKind = 'SALE' | 'RETURN';

export interface TemporalProductFact {
  kind: FactKind;
  id: string;
  saleId: string;
  at: Date;
  dateSource: 'costoVentaFecha' | 'createdAt';
  // Original sale location, not evidence of where the return took place.
  salePointOfSaleId: string;
}

export interface UnresolvedProductFact {
  kind: FactKind;
  id: string;
  saleId: string;
  reason: 'MISSING_OR_INVALID_INSTANT' | 'MISSING_SALE';
}

function eligible(sale: ProductSaleSource): boolean {
  return sale.hasProductEvidence && sale.ventaPadreId === null && sale.deletedAt === null
    && (sale.estado === 'ENTREGADA' || sale.estado === 'FACTURADA');
}

function validInstant(at: Date | null): at is Date {
  return at !== null && Number.isFinite(at.getTime());
}

/**
 * Selects documentary facts from one source row per document already scoped by
 * the caller. No monetary valuation, location attribution for returns or
 * service/repair coverage. No filtering by the original sale's date for returns.
 */
export function selectTemporalProductFacts(
  sales: readonly ProductSaleSource[],
  returns: readonly ProductReturnSource[],
): { facts: TemporalProductFact[]; unresolved: UnresolvedProductFact[] } {
  const facts: TemporalProductFact[] = [];
  const unresolved: UnresolvedProductFact[] = [];
  const bySaleId = new Map<string, ProductSaleSource>();
  const seenReturns = new Set<string>();

  for (const sale of sales) {
    const id = sale.ventaId;
    if (bySaleId.has(id)) throw new RangeError('Venta duplicada en fuente temporal');
    bySaleId.set(id, sale);
    if (!eligible(sale)) continue;
    const identity = { kind: 'SALE' as const, id, saleId: id };
    if (!validInstant(sale.costoVentaFecha)) {
      unresolved.push({ ...identity, reason: 'MISSING_OR_INVALID_INSTANT' });
      continue;
    }
    facts.push({
      ...identity, at: sale.costoVentaFecha, dateSource: 'costoVentaFecha',
      salePointOfSaleId: sale.puntoDeVentaId,
    });
  }

  for (const refund of returns) {
    const id = refund.devolucionId;
    if (seenReturns.has(id)) throw new RangeError('Devolución duplicada en fuente temporal');
    seenReturns.add(id);
    if (refund.estado !== 'REGISTRADA') continue;
    const identity = { kind: 'RETURN' as const, id, saleId: refund.ventaId };
    const sale = bySaleId.get(refund.ventaId);
    if (!sale) {
      unresolved.push({ ...identity, reason: 'MISSING_SALE' });
      continue;
    }
    if (!eligible(sale)) continue;
    if (!validInstant(refund.createdAt)) {
      unresolved.push({ ...identity, reason: 'MISSING_OR_INVALID_INSTANT' });
      continue;
    }
    facts.push({
      ...identity, at: refund.createdAt, dateSource: 'createdAt',
      salePointOfSaleId: sale.puntoDeVentaId,
    });
  }

  return { facts, unresolved };
}
