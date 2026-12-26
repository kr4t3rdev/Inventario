import type { Prisma } from '@/generated/prisma/client';
import type { DocumentaryAmountFact } from './temporal-document-amounts';
import type { TemporalProductFact } from './temporal-product-facts';

export type ReturnDocumentaryAmountDb = Pick<Prisma.TransactionClient, 'devolucionVenta'>;

interface UnresolvedReturnSource {
  id: string;
  reason: 'MISSING_RETURN_SOURCE' | 'RETURN_SOURCE_MISMATCH'
    | 'MISSING_CURRENCY' | 'MISSING_OR_INVALID_AMOUNT';
}

/**
 * Reads only amounts of returns already selected for the civil period and
 * validated as documentary facts. The caller supplies the same consistent
 * transaction snapshot and existing tenant scope.
 *
 * DevolucionVenta.total is a net integer in documented minor units; moneda
 * is the persisted original currency. No sale amount, FX, tax or shipping
 * evidence is inferred. This result cannot establish complete sales/net.
 */
export async function readReturnDocumentaryAmounts(
  db: ReturnDocumentaryAmountDb,
  tenantId: string,
  selected: readonly TemporalProductFact[],
) {
  const returns = selected.filter((fact) => fact.kind === 'RETURN');
  const ids = returns.map(({ id }) => id);
  if (new Set(ids).size !== ids.length) throw new RangeError('Devolución documental duplicada');
  const amounts: DocumentaryAmountFact[] = [];
  const unresolvedSources: UnresolvedReturnSource[] = [];

  if (ids.length) {
    const rows = await db.devolucionVenta.findMany({
      where: { tenantId, estado: 'REGISTRADA', devolucionId: { in: ids } },
      select: { devolucionId: true, ventaId: true, createdAt: true, total: true, moneda: true },
    });
    const byId = new Map(rows.map((row) => [row.devolucionId, row]));

    for (const fact of returns) {
      const identity = { kind: 'RETURN' as const, id: fact.id };
      const row = byId.get(fact.id);
      if (!row || row.ventaId !== fact.saleId || row.createdAt.getTime() !== fact.at.getTime()) {
        amounts.push({ ...identity, currency: null, amountMinor: null });
        unresolvedSources.push({
          id: fact.id, reason: row ? 'RETURN_SOURCE_MISMATCH' : 'MISSING_RETURN_SOURCE',
        });
        continue;
      }
      if (!row.moneda || row.moneda.trim() !== row.moneda) {
        amounts.push({ ...identity, currency: null, amountMinor: null });
        unresolvedSources.push({ id: fact.id, reason: 'MISSING_CURRENCY' });
        continue;
      }
      if (!Number.isSafeInteger(row.total) || row.total < 0) {
        amounts.push({ ...identity, currency: row.moneda, amountMinor: null });
        unresolvedSources.push({ id: fact.id, reason: 'MISSING_OR_INVALID_AMOUNT' });
        continue;
      }
      amounts.push({ ...identity, currency: row.moneda, amountMinor: String(row.total) });
    }
  }

  return { scope: 'RETURN_DOCUMENTARY_AMOUNTS_ONLY' as const, amounts, unresolvedSources };
}
