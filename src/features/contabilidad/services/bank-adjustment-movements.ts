import { Prisma } from '@/generated/prisma/client';

interface BankAdjustmentScope {
  tenantId: string;
  accountId: string;
  currency: string;
  from: Date;
  until: Date;
}

/**
 * @description Lee los ajustes bancarios por su fecha efectiva.
 * @param client - Cliente de la transacción que obtiene la evidencia.
 * @param scope - Cuenta, moneda e intervalo consultado.
 * @returns Débitos y abonos en la moneda de la cuenta.
 */
export async function readBankAdjustmentMovements(
  client: {
    ajusteBancario: Pick<Prisma.TransactionClient['ajusteBancario'], 'findMany'>;
  },
  scope: BankAdjustmentScope,
) {
  const adjustments = await client.ajusteBancario.findMany({
    where: {
      tenantId: scope.tenantId,
      cuentaId: scope.accountId,
      cuentaBancaria: { tenantId: scope.tenantId },
      fechaOperacion: { gte: scope.from, lt: scope.until },
    },
    orderBy: [{ fechaOperacion: 'asc' }, { ajusteId: 'asc' }],
    select: { ajusteId: true, fechaOperacion: true, tipo: true, monto: true, moneda: true },
  });
  return adjustments.map((adjustment) => {
    const { tipo, moneda } = adjustment;
    const amount = new Prisma.Decimal(adjustment.monto);
    if ((tipo !== 'ingreso' && tipo !== 'egreso') || moneda !== scope.currency ||
      !amount.isFinite() || !amount.gt(0)) {
      throw new Error('Ajuste bancario no verificable');
    }
    return {
      id: `ajuste:${adjustment.ajusteId}`,
      at: adjustment.fechaOperacion,
      delta: (tipo === 'egreso' ? amount.negated() : amount).toFixed(),
      currency: moneda,
    };
  });
}
