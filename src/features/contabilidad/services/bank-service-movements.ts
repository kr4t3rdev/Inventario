import { z } from 'zod';

import { Prisma } from '@/generated/prisma/client';

const bankEffects = z.array(z.object({
  cuentaId: z.string().min(1),
  moneda: z.string().min(1),
  delta: z.string().max(80).refine((value) => {
    try {
      const amount = new Prisma.Decimal(value);
      return amount.isFinite() && !amount.isZero();
    } catch {
      return false;
    }
  }),
})).min(1).max(2);

interface BankServiceScope {
  tenantId: string;
  accountId: string;
  currency: string;
  from: Date;
  until: Date;
}

/**
 * @description Lee abonos y débitos persistidos de conciliaciones de servicios.
 * @param client - Cliente de la transacción que obtiene la evidencia.
 * @param scope - Cuenta bancaria, moneda e intervalo de fechas efectivas.
 * @returns Los efectos de la cuenta. Una operación sin evidencia impide certificar el intervalo.
 */
export async function readBankServiceMovements(
  client: Pick<Prisma.TransactionClient, 'reconciliacionServicio'>,
  scope: BankServiceScope,
) {
  // Una fila puede señalar otra cuenta como destino y debitar la cuenta consultada.
  const rows = await client.reconciliacionServicio.findMany({
    where: { tenantId: scope.tenantId, fechaReconciliacion: { gte: scope.from, lt: scope.until } },
    orderBy: [{ fechaReconciliacion: 'asc' }, { reconciliacionId: 'asc' }],
    select: { reconciliacionId: true, cuentaId: true, fechaReconciliacion: true, efectosBancarios: true },
  });
  return rows.flatMap((row) => {
    const parsed = bankEffects.safeParse(row.efectosBancarios);
    const invalid = () => new Error('Efecto bancario de cobro de servicio no verificable');
    if (!parsed.success) throw invalid();
    const [credit, debit] = parsed.data;
    const amount = new Prisma.Decimal(credit.delta);
    if (credit.cuentaId !== row.cuentaId || !amount.gt(0) ||
      (debit && (credit.cuentaId === debit.cuentaId || !amount.negated().eq(debit.delta)))) {
      throw invalid();
    }
    const effect = parsed.data.find(({ cuentaId }) => cuentaId === scope.accountId);
    if (!effect) return [];
    if (effect.moneda !== scope.currency) throw invalid();
    return [{
      id: `reconciliacion-servicio:${row.reconciliacionId}:${effect.cuentaId}`,
      at: row.fechaReconciliacion,
      delta: new Prisma.Decimal(effect.delta).toFixed(),
      currency: effect.moneda,
    }];
  });
}
