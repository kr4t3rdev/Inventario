import { Prisma } from '@/generated/prisma/client';

interface BankExpenseScope {
  tenantId: string;
  accountId: string;
  currency: string;
  from: Date;
  until: Date;
}

/**
 * @description Lee débitos bancarios reconocibles del flujo de pago de gastos.
 * @param client - Cliente de la transacción que obtiene la evidencia.
 * @param scope - Cuenta, moneda e intervalo de fechas efectivas.
 * @returns Débitos verificables, o error si una fila puede provenir de otro flujo.
 */
export async function readBankExpenseMovements(
  client: Pick<Prisma.TransactionClient, 'reconciliacionGasto'>,
  scope: BankExpenseScope,
) {
  const rows = await client.reconciliacionGasto.findMany({
    where: {
      tenantId: scope.tenantId,
      cuentaId: scope.accountId,
      cuentaBancaria: { tenantId: scope.tenantId },
      estado: { not: 'PENDIENTE' },
      fechaReconciliacion: { gte: scope.from, lt: scope.until },
    },
    orderBy: [{ fechaReconciliacion: 'asc' }, { reconciliacionId: 'asc' }],
    select: {
      reconciliacionId: true, fechaReconciliacion: true, monto: true, moneda: true,
      tasaCambio: true, estado: true, fxProvenanceSource: true, montoBanco: true, monedaBanco: true,
    },
  });
  return rows.map((row) => {
    const amount = new Prisma.Decimal(row.monto);
    const rate = new Prisma.Decimal(row.moneda === scope.currency ? 1 : row.tasaCambio ?? 0);
    // Una aplicación de anticipo también puede crear una conciliación pagada sin debitar el banco.
    const containsBankEvidence = row.montoBanco != null || row.monedaBanco != null;
    const bankAmount = containsBankEvidence
      ? new Prisma.Decimal(row.montoBanco ?? 0)
      : amount.times(rate);
    const currencyVerified = containsBankEvidence
      ? row.monedaBanco === scope.currency
      : row.fxProvenanceSource === 'pago-gastos-workflow' && amount.gt(0) && rate.gt(0);
    if (!currencyVerified || (row.estado !== 'PAGADA' && row.estado !== 'PARCIAL') ||
      !bankAmount.isFinite() || !bankAmount.gt(0)) {
      throw new Error('Egreso no verificable en la moneda de la cuenta');
    }
    return {
      id: `reconciliacion-gasto:${row.reconciliacionId}`,
      at: row.fechaReconciliacion,
      delta: bankAmount.negated().toFixed(),
      currency: scope.currency,
    };
  });
}
