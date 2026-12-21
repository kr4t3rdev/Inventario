import { Prisma } from '@/generated/prisma/client';

interface BankCapitalScope {
  tenantId: string;
  accountId: string;
  currency: string;
  from: Date;
  until: Date;
}

/**
 * @description Lee abonos de capital y deuda externa y pagos directos de esa deuda.
 * @param client - Cliente de la transacción que obtiene la evidencia.
 * @param scope - Cuenta, moneda e intervalo. El saldo previo debe excluir abonos
 * con fecha en el intervalo, incluso las contrapartidas de una apertura bancaria.
 * @returns Movimientos registrados directamente en capital, sin usar el submayor de deuda cash.
 */
export async function readBankCapitalMovements(
  client: {
    inyeccionCapital: Pick<Prisma.TransactionClient['inyeccionCapital'], 'findMany'>;
    pagoDeuda: Pick<Prisma.TransactionClient['pagoDeuda'], 'findMany'>;
  },
  scope: BankCapitalScope,
) {
  const account = {
    cuentaId: scope.accountId,
    cuentaBancaria: { tenantId: scope.tenantId },
    OR: [{ tenantId: scope.tenantId }, { tenantId: null }],
  };
  const range = { gte: scope.from, lt: scope.until };
  const [injections, payments] = await Promise.all([
    client.inyeccionCapital.findMany({
      where: { ...account, fechaRegistro: range },
      orderBy: [{ fechaRegistro: 'asc' }, { id: 'asc' }],
      select: { id: true, fechaRegistro: true, montoRecibido: true, moneda: true },
    }),
    client.pagoDeuda.findMany({
      where: {
        ...account,
        fechaPago: range,
        inyeccion: { cuentaBancaria: { tenantId: scope.tenantId }, tipo: 'DEUDA_EXTERNA' },
      },
      orderBy: [{ fechaPago: 'asc' }, { id: 'asc' }],
      select: { id: true, fechaPago: true, montoPagado: true, inyeccion: { select: { moneda: true } } },
    }),
  ]);

  return [
    ...injections.map((row) => ({
      id: `inyeccion:${row.id}`, at: row.fechaRegistro, currency: row.moneda,
      amount: new Prisma.Decimal(row.montoRecibido), debit: false,
    })),
    ...payments.map((row) => ({
      id: `pago-deuda-externa:${row.id}`, at: row.fechaPago, currency: row.inyeccion.moneda,
      amount: new Prisma.Decimal(row.montoPagado), debit: true,
    })),
  ].map(({ id, at, currency, amount, debit }) => {
    if (currency !== scope.currency || !amount.isFinite() || !amount.gt(0)) {
      throw new Error('Movimiento de capital o deuda externa no verificable');
    }
    return { id, at, currency, delta: (debit ? amount.negated() : amount).toFixed() };
  });
}
