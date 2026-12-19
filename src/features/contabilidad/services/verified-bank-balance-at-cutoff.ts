import { Prisma } from '@/generated/prisma/client';
import { prisma } from '@/lib/prisma';

import { deriveBankBalanceAtCutoff } from './bank-balance-at-cutoff';
import { assertBankLedgerCoverage } from './bank-ledger-coverage';
import { collectBankMovementsForCutoff } from './bank-movements-for-cutoff';
import { assertBankWriteCoverage } from './bank-write-coverage';

interface VerifiedBankBalanceScope {
  tenantId: string;
  accountId: string;
  cutoff: Date;
}

/** Evidencia bancaria insuficiente con un mensaje seguro para la apertura. */
export class BankCutoffEvidenceError extends Error {}

type BankDb = Pick<typeof prisma, '$transaction'>;

/**
 * @description Reconstruye el saldo de una cuenta y contrasta tres fuentes en la misma instantánea.
 * @param scope - Cuenta bancaria del tenant y fecha efectiva de corte exclusiva.
 * @param db - Cliente que inicia la transacción de lectura.
 * @returns Saldo certificado y referencia a las fechas y al ancla usadas.
 */
export async function readVerifiedBankBalanceAtCutoff(
  scope: VerifiedBankBalanceScope,
  db: BankDb = prisma,
) {
  return db.$transaction(
    (tx) => readVerifiedBankBalanceAtCutoffInTransaction(tx, scope),
    { isolationLevel: 'RepeatableRead' },
  );
}

/**
 * @description Verifica el saldo bancario dentro de la transacción del cierre que la invoca.
 * @param tx - Cliente transaccional que conserva el snapshot contable del cierre.
 * @param scope - Cuenta bancaria del tenant y fecha efectiva de corte exclusiva.
 * @returns Saldo certificado y referencia a las fechas y al ancla usadas.
 */
export async function readVerifiedBankBalanceAtCutoffInTransaction(
  tx: Prisma.TransactionClient,
  scope: VerifiedBankBalanceScope,
) {
    const { tenantId, accountId, cutoff } = scope;
    const fail = () => new Error('Saldo bancario al corte no verificable');
    if (!Number.isFinite(cutoff.getTime())) throw fail();
    const [snapshot] = await tx.$queryRaw<Array<{ at: Date }>>`
      SELECT statement_timestamp() AS "at"
    `;
    const [account, opening, policy] = await Promise.all([
      tx.cuentaBancaria.findFirst({
        where: { tenantId, cuentaId: accountId },
        select: { saldo: true, moneda: true, cuentaContableInicialId: true },
      }),
      tx.auditoriaEscrituraBancaria.findFirst({
        where: {
          tenantId, cuentaId: accountId, operacion: { in: ['INSERT', 'ANCLA'] },
          registradaAt: { lte: cutoff },
        },
        orderBy: { secuencia: 'desc' },
      }),
      tx.tenantAccountingPolicy.findUnique({
        where: { tenantId }, select: { functionalCurrencyCode: true },
      }),
    ]);
    if (!account || !policy || !snapshot || cutoff > snapshot.at) throw fail();
    if (account.moneda !== policy.functionalCurrencyCode) {
      throw new BankCutoffEvidenceError(
        'Saldo bancario al corte no verificable: falta valoración histórica en moneda funcional',
      );
    }
    if (!opening || opening.saldoDespues === null) {
      throw new BankCutoffEvidenceError(
        'Saldo bancario al corte no verificable: falta un ancla bancaria al corte',
      );
    }
    if (!account.cuentaContableInicialId) {
      throw new BankCutoffEvidenceError(
        'Saldo bancario al corte no verificable: falta el vínculo con el libro mayor',
      );
    }

    const ledgerAccountId = account.cuentaContableInicialId;
    const from = opening.registradaAt;
    const until = snapshot.at;
    const currency = account.moneda;
    const movementScope = { tenantId, accountId, currency, from, until };
    const movements = await collectBankMovementsForCutoff(tx, movementScope);
    const transactionByMovementId = await assertBankLedgerCoverage(tx, {
      ...movementScope, ledgerAccountId, movements, requireFunctionalMatch: true,
    });
    await assertBankWriteCoverage(tx, {
      tenantId, accountId, ledgerAccountId, currency, openingSequence: opening.secuencia,
      openingAt: from, openingAmount: String(opening.saldoDespues),
      controlAmount: String(account.saldo),
      movements: movements.map((movement) => ({
        ...movement,
        transaccion: transactionByMovementId.get(movement.id) ?? '',
      })),
    });

    const { _sum } = await tx.asientoLinea.aggregate({
      where: {
        tenantId, cuentaId: ledgerAccountId,
        asiento: {
          tenantId, fecha: { lt: from },
          OR: [{ estado: 'CONTABILIZADO' }, { estado: 'ANULADO', revertidoPorId: { not: null } }],
        },
      },
      _sum: { debe: true, haber: true },
    });
    const ledgerOpening = new Prisma.Decimal(_sum.debe ?? 0).minus(_sum.haber ?? 0);
    if (!ledgerOpening.eq(opening.saldoDespues)) throw fail();

    const balance = deriveBankBalanceAtCutoff({
      currency, cutoff, opening: { at: from, amount: String(opening.saldoDespues) },
      control: { at: until, amount: String(account.saldo) }, movements,
    });
    return { balance, currency, openingAt: from, controlAt: until, openingSequence: opening.secuencia.toString() };
}
