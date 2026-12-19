import type { Prisma } from '@/generated/prisma/client';

import { readBankAdjustmentMovements } from './bank-adjustment-movements';
import { readBankAdvanceMovements } from './bank-advance-movements';
import { readBankCapitalMovements } from './bank-capital-movements';
import { readBankCashMovements } from './bank-cash-movements';
import { readBankExpenseMovements } from './bank-expense-movements';
import { readBankPayableMovements } from './bank-payable-movements';
import { readBankReversalMovements } from './bank-reversal-movements';
import { readBankSaleReceipts } from './bank-sale-receipts';
import { readBankServiceMovements } from './bank-service-movements';
import { readBankTransferMovements } from './bank-transfer-movements';

interface BankMovementScope {
  tenantId: string;
  accountId: string;
  currency: string;
  from: Date;
  until: Date;
}

/**
 * @description Reúne movimientos operativos para reconstruir una cuenta al corte.
 * @param tx - Transacción que lee las fuentes bajo una misma instantánea.
 * @param scope - Cuenta, moneda y fechas efectivas, con límite superior exclusivo.
 * @returns Movimientos de las fuentes conocidas. La cobertura se acredita aparte.
 */
export async function collectBankMovementsForCutoff(
  tx: Prisma.TransactionClient,
  scope: BankMovementScope,
) {
  const sources = await Promise.all([
    readBankAdjustmentMovements(tx, scope),
    readBankAdvanceMovements(tx, scope),
    readBankCapitalMovements(tx, scope),
    readBankCashMovements(tx, scope),
    readBankExpenseMovements(tx, scope),
    readBankPayableMovements(tx, scope),
    readBankReversalMovements(tx, scope),
    readBankSaleReceipts(tx, scope),
    readBankServiceMovements(tx, scope),
    readBankTransferMovements(tx, scope),
  ]);
  return sources.flat().sort((a, b) => a.at.getTime() - b.at.getTime() ||
    (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}
