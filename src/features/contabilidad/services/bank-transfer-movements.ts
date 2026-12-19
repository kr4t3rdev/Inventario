import { Prisma } from '@/generated/prisma/client';

interface BankTransferScope {
  tenantId: string;
  accountId: string;
  currency: string;
  from: Date;
  until: Date;
}

/**
 * @description Lee la parte de cada transferencia correspondiente a una cuenta bancaria.
 * @param client - Cliente de la transacción que obtiene la evidencia.
 * @param scope - Cuenta, moneda e intervalo de fechas efectivas.
 * @returns Débitos y abonos por el importe registrado en la moneda de la cuenta.
 */
export async function readBankTransferMovements(
  client: Pick<Prisma.TransactionClient, 'transferenciaBancaria'>,
  scope: BankTransferScope,
) {
  const transfers = await client.transferenciaBancaria.findMany({
    where: {
      tenantId: scope.tenantId,
      cuentaOrigen: { tenantId: scope.tenantId },
      cuentaDestino: { tenantId: scope.tenantId },
      OR: [{ cuentaOrigenId: scope.accountId }, { cuentaDestinoId: scope.accountId }],
      fechaTransferencia: { gte: scope.from, lt: scope.until },
    },
    orderBy: [{ fechaTransferencia: 'asc' }, { transferenciaId: 'asc' }],
    select: {
      transferenciaId: true, fechaTransferencia: true, existe: true,
      cuentaOrigenId: true, cuentaDestinoId: true,
      montoOrigen: true, montoDestino: true, monedaOrigen: true, monedaDestino: true,
    },
  });
  return transfers.map((transfer) => {
    const outgoing = transfer.cuentaOrigenId === scope.accountId;
    const incoming = transfer.cuentaDestinoId === scope.accountId;
    const currency = outgoing ? transfer.monedaOrigen : transfer.monedaDestino;
    const amount = new Prisma.Decimal(outgoing ? transfer.montoOrigen : transfer.montoDestino);
    if (!transfer.existe || outgoing === incoming || currency !== scope.currency ||
      !amount.isFinite() || !amount.gt(0)) {
      throw new Error('Transferencia bancaria no verificable');
    }
    return {
      id: `transfer:${transfer.transferenciaId}:${outgoing ? 'out' : 'in'}`,
      at: transfer.fechaTransferencia,
      delta: (outgoing ? amount.negated() : amount).toFixed(),
      currency,
    };
  });
}
