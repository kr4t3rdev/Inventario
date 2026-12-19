import { Prisma } from '@/generated/prisma/client';
import { parseBankSaleEffects } from './bank-sale-effects';

interface BankSaleReceiptScope {
  tenantId: string;
  accountId: string;
  currency: string;
  from: Date;
  until: Date;
}

/**
 * @description Lee abonos de conciliaciones de venta y cobros externos de CxC vigentes.
 * @param client - Cliente de la transacción que obtiene la evidencia.
 * @param scope - Cuenta bancaria, moneda e intervalo de fechas efectivas.
 * @returns Efectos en moneda de la cuenta, incluido el débito de un traspaso.
 */
export async function readBankSaleReceipts(
  client: Pick<Prisma.TransactionClient, 'reconciliacionVenta'>,
  scope: BankSaleReceiptScope,
) {
  const receipts = await client.reconciliacionVenta.findMany({
    where: {
      tenantId: scope.tenantId,
      tipoReconciliacion: null,
      fechaReconciliacion: { gte: scope.from, lt: scope.until },
    },
    orderBy: [{ fechaReconciliacion: 'asc' }, { reconciliacionId: 'asc' }],
    select: { reconciliacionId: true, fechaReconciliacion: true, cuentaId: true, efectosBancarios: true },
  });
  return receipts.flatMap((receipt) => {
    const effects = parseBankSaleEffects(receipt.efectosBancarios, receipt.cuentaId);
    if (!effects) throw new Error('Cobro bancario no verificable');
    const effect = effects.find(({ cuentaId }) => cuentaId === scope.accountId);
    if (!effect) return [];
    if (effect.moneda !== scope.currency) throw new Error('Cobro bancario no verificable');
    return [{
      id: `reconciliacion-venta:${receipt.reconciliacionId}`,
      at: receipt.fechaReconciliacion,
      delta: new Prisma.Decimal(effect.delta).toFixed(),
      currency: effect.moneda,
    }];
  });
}
