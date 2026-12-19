import { Prisma } from '@/generated/prisma/client';

const Decimal = Prisma.Decimal.clone({ precision: 80 });

interface BankWriteCoverage {
  tenantId: string;
  accountId: string;
  ledgerAccountId: string | null;
  currency: string;
  openingSequence: bigint;
  openingAt: Date;
  openingAmount: string;
  controlAmount: string;
  movements: readonly { currency: string; delta: string; transaccion: string }[];
}

/**
 * @description Contrasta saldos operativos con todas las escrituras físicas desde un alta o captura inicial.
 * @param tx - Transacción con la misma instantánea que la reconstrucción y el saldo de control.
 * @param scope - Captura verificada y movimientos comprendidos entre ella y la instantánea.
 * @returns Sin valor si la cadena de saldos y los importes firmados coinciden.
 * La fecha efectiva y el origen de cada movimiento se validan contra el libro mayor.
 */
export async function assertBankWriteCoverage(
  tx: Prisma.TransactionClient,
  scope: BankWriteCoverage,
): Promise<void> {
  const fail = () => new Error('Escrituras bancarias sin cobertura verificable');
  const [account, writes] = await Promise.all([
    tx.cuentaBancaria.findFirst({
      where: { tenantId: scope.tenantId, cuentaId: scope.accountId },
      select: { saldo: true, moneda: true, cuentaContableInicialId: true },
    }),
    tx.auditoriaEscrituraBancaria.findMany({
      where: {
        tenantId: scope.tenantId, cuentaId: scope.accountId,
        secuencia: { gte: scope.openingSequence },
      },
      orderBy: { secuencia: 'asc' },
    }),
  ]);
  const [opening, ...changes] = writes;
  const initial = new Decimal(scope.openingAmount);
  const control = new Decimal(scope.controlAmount);
  if (!account || account.moneda !== scope.currency ||
    account.cuentaContableInicialId !== scope.ledgerAccountId || !control.eq(account.saldo) ||
    !opening || opening.secuencia !== scope.openingSequence ||
    (opening.operacion !== 'INSERT' && opening.operacion !== 'ANCLA') ||
    opening.registradaAt.getTime() !== scope.openingAt.getTime() ||
    opening.saldoAntes !== null || opening.saldoDespues === null || !initial.eq(opening.saldoDespues) ||
    opening.monedaDespues !== scope.currency || opening.cuentaMayorDespues !== scope.ledgerAccountId) {
    throw fail();
  }

  const remaining = new Map<string, number>();
  for (const movement of scope.movements) {
    const delta = new Decimal(movement.delta);
    if (movement.currency !== scope.currency || !delta.isFinite() || delta.isZero()) throw fail();
    const transaccion = movement.transaccion.trim();
    if (!transaccion) throw fail();
    const key = `${transaccion}:${delta.toFixed()}`;
    remaining.set(key, (remaining.get(key) ?? 0) + 1);
  }
  let previous = initial;
  for (const write of changes) {
    if (write.operacion !== 'UPDATE' || write.saldoAntes === null || write.saldoDespues === null ||
      write.monedaAntes !== scope.currency || write.monedaDespues !== scope.currency ||
      write.cuentaMayorAntes !== scope.ledgerAccountId ||
      write.cuentaMayorDespues !== scope.ledgerAccountId || !previous.eq(write.saldoAntes)) {
      throw fail();
    }

    const next = new Decimal(write.saldoDespues);
    if (!next.isFinite()) throw fail();
    const key = `${write.transaccion}:${next.minus(previous).toFixed()}`;
    const count = remaining.get(key);
    if (!count) throw fail();
    if (count === 1) remaining.delete(key);
    else remaining.set(key, count - 1);
    previous = next;
  }
  if (!previous.eq(control) || remaining.size) throw fail();
}
