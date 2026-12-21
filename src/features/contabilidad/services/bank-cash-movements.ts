import { Prisma } from '@/generated/prisma/client';

const CASH_TYPES = [
  'PRESTAMO_CASH_DESEMBOLSO', 'PRESTAMO_CASH', 'DEUDA_CASH_DESEMBOLSO', 'DEUDA_CASH',
];

interface BankCashScope {
  tenantId: string;
  accountId: string;
  currency: string;
  from: Date;
  until: Date;
}

/**
 * @description Lee los movimientos de préstamos y deudas cash desde su conciliación.
 * @param client - Cliente de la transacción que obtiene la evidencia.
 * @param scope - Cuenta bancaria, moneda e intervalo de fechas efectivas.
 * @returns Movimientos con el importe que afectó el saldo bancario.
 */
export async function readBankCashMovements(
  client: {
    reconciliacionVenta: Pick<Prisma.TransactionClient['reconciliacionVenta'], 'findMany'>;
  },
  scope: BankCashScope,
) {
  const rows = await client.reconciliacionVenta.findMany({
    where: {
      tenantId: scope.tenantId,
      cuentaId: scope.accountId,
      cuentaBancaria: { tenantId: scope.tenantId },
      fechaReconciliacion: { gte: scope.from, lt: scope.until },
      tipoReconciliacion: { in: CASH_TYPES },
    },
    orderBy: [{ fechaReconciliacion: 'asc' }, { reconciliacionId: 'asc' }],
    select: {
      reconciliacionId: true, fechaReconciliacion: true, tipoReconciliacion: true,
      moneda: true, monto: true, monedaCuenta: true, montoCuenta: true,
    },
  });

  return rows.map((row) => {
    const currency = row.montoCuenta === null ? row.moneda : row.monedaCuenta;
    const amount = new Prisma.Decimal(row.montoCuenta ?? row.monto);
    const type = row.tipoReconciliacion;
    if (type === null || !CASH_TYPES.includes(type) || currency !== scope.currency ||
      !amount.isFinite() || !amount.gt(0)) {
      throw new Error('Movimiento de préstamo o deuda no verificable');
    }
    const debit = type === 'DEUDA_CASH' || type === 'PRESTAMO_CASH_DESEMBOLSO';
    return {
      id: `reconciliacion-venta:${row.reconciliacionId}`,
      at: row.fechaReconciliacion,
      delta: (debit ? amount.negated() : amount).toFixed(),
      currency,
    };
  });
}
