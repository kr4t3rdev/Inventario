import { Prisma } from '@/generated/prisma/client';

interface BankPayableScope {
  tenantId: string;
  accountId: string;
  currency: string;
  from: Date;
  until: Date;
}

/**
 * @description Lee pagos de CxP que debitaban directamente la cuenta bancaria.
 * @param client - Cliente de la transacción que obtiene la evidencia.
 * @param scope - Cuenta, moneda e intervalo de fechas efectivas.
 * @returns Débitos en la moneda original de la cuenta.
 */
export async function readBankPayableMovements(
  client: Pick<Prisma.TransactionClient, 'pagoCuentaPorPagar'>,
  scope: BankPayableScope,
) {
  const payments = await client.pagoCuentaPorPagar.findMany({
    where: {
      tenantId: scope.tenantId,
      cuentaId: scope.accountId,
      cuentaBancaria: { tenantId: scope.tenantId },
      fechaPago: { gte: scope.from, lt: scope.until },
    },
    orderBy: [{ fechaPago: 'asc' }, { pagoCuentaPorPagarId: 'asc' }],
    select: { pagoCuentaPorPagarId: true, fechaPago: true, monto: true, moneda: true },
  });
  // Los pagos vía conciliación de gastos no vinculan una cuenta directamente.
  return payments.map((payment) => {
    if (payment.moneda !== scope.currency) {
      throw new Error('El pago de CxP carece de evidencia en la moneda de la cuenta');
    }
    const amount = new Prisma.Decimal(payment.monto);
    if (!amount.isFinite() || !amount.gt(0)) {
      throw new Error('El pago de CxP tiene un importe inválido');
    }
    return {
      id: `pago-cxp:${payment.pagoCuentaPorPagarId}`,
      at: payment.fechaPago,
      delta: amount.negated().toFixed(),
      currency: scope.currency,
    };
  });
}
