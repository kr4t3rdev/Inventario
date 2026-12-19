import { Prisma } from '@/generated/prisma/client';

const origins: ReadonlyMap<string, string> = new Map([
  ['reconciliacion_venta', 'reconciliacion-venta'],
  ['cobro_cxc_externo', 'reconciliacion-venta'],
  ['pago_cxp_externo', 'pago-cxp'],
  ['reconciliacion_gasto', 'reconciliacion-gasto'],
  ['reconciliacion_servicio', 'reconciliacion-servicio'],
  ['ajuste_bancario', 'ajuste'],
  ['inyeccion_capital', 'inyeccion'],
  ['anticipo_movimiento', 'anticipo'],
]);

interface BankLedgerCoverage {
  tenantId: string;
  accountId: string;
  ledgerAccountId: string;
  requireFunctionalMatch?: boolean;
  currency: string;
  from: Date;
  until: Date;
  movements: readonly { id: string; at: Date; delta: string; currency: string }[];
}

/** @description Construye la clave común de un asiento con origen bancario reconocido. */
function movementId(origin: { origenTipo: string; origenId: string }, accountId: string) {
  const source = origins.get(origin.origenTipo);
  if (!source) return null;
  const id = `${source}:${origin.origenId}`;
  return source === 'reconciliacion-servicio' ? `${id}:${accountId}` : id;
}

/**
 * @description Comprueba cobertura de movimientos contra el mayor de una cuenta exclusiva.
 * @param tx - Transacción que comparte una instantánea con la lectura operativa.
 * @param scope - Cuenta, referencia contable e intervalo. La referencia debe ser exclusiva.
 * @returns Sin valor si cada línea y cada movimiento coinciden en origen, fecha y monto.
 */
export async function assertBankLedgerCoverage(
  tx: Prisma.TransactionClient,
  scope: BankLedgerCoverage,
): Promise<Map<string, string>> {
  const [bankAccounts, sharedRole] = await Promise.all([
    tx.cuentaBancaria.findMany({
      where: { tenantId: scope.tenantId, cuentaContableInicialId: scope.ledgerAccountId },
      take: 2,
      select: {
        cuentaId: true, moneda: true,
        cuentaContableInicial: { select: { tipo: true, naturaleza: true } },
      },
    }),
    tx.cuentaRolTenant.findFirst({
      where: { tenantId: scope.tenantId, cuentaId: scope.ledgerAccountId },
      select: { cuentaRolId: true },
    }),
  ]);
  const [bank] = bankAccounts;
  if (bankAccounts.length !== 1 || bank.cuentaId !== scope.accountId ||
    bank.moneda !== scope.currency || bank.cuentaContableInicial?.tipo !== 'ACTIVO' ||
    bank.cuentaContableInicial.naturaleza !== 'DEUDORA' || sharedRole) {
    throw new Error('Vínculo bancario no exclusivo o no verificable en el libro mayor');
  }
  const fail = () => new Error('Cobertura bancaria no verificable contra el libro mayor');
  const lines = await tx.asientoLinea.findMany({
    where: {
      tenantId: scope.tenantId,
      cuentaId: scope.ledgerAccountId,
      asiento: {
        tenantId: scope.tenantId,
        fecha: { gte: scope.from, lt: scope.until },
        OR: [{ estado: 'CONTABILIZADO' }, { estado: 'ANULADO', revertidoPorId: { not: null } }],
      },
    },
    select: {
      debe: true, haber: true, montoOriginal: true, monedaOriginal: true,
      asiento: { select: { asientoId: true, fecha: true, origenTipo: true, origenId: true } },
    },
  });
  const transactionRows = lines.length ? await tx.$queryRaw<
    Array<{ asientoId: string; transaccion: string | null }>
  >`
    SELECT "asientoId", "transaccion"
    FROM "asientos"
    WHERE "tenantId" = ${scope.tenantId}
      AND "asientoId" IN (${Prisma.join([...new Set(lines.map(({ asiento }) => asiento.asientoId))])})
  ` : [];
  const transactionByJournalId = new Map(
    transactionRows.map(({ asientoId, transaccion }) => [asientoId, transaccion]),
  );
  const reversedIds = lines
    .filter(({ asiento }) => asiento.origenTipo === 'REVERSO_ASIENTO')
    .map(({ asiento }) => asiento.origenId);
  const originals = reversedIds.length ? await tx.asiento.findMany({
    where: { tenantId: scope.tenantId, asientoId: { in: reversedIds }, estado: 'ANULADO' },
    select: { asientoId: true, origenTipo: true, origenId: true, revertidoPorId: true },
  }) : [];
  const originalById = new Map(originals.map((entry) => [entry.asientoId, entry]));
  const pending = new Map(scope.movements.map((entry) => [entry.id, entry]));
  const transactionByMovementId = new Map<string, string>();
  if (pending.size !== scope.movements.length) throw fail();

  for (const line of lines) {
    const { asiento } = line;
    const reversed = asiento.origenTipo === 'REVERSO_ASIENTO';
    const original = reversed ? originalById.get(asiento.origenId) : asiento;
    if (!original || (reversed && originalById.get(asiento.origenId)?.revertidoPorId !== asiento.asientoId)) {
      throw fail();
    }
    const id = movementId(original, scope.accountId);
    if (!id || !line.montoOriginal.gt(0) || line.monedaOriginal !== scope.currency ||
      !((line.debe.gt(0) && line.haber.isZero()) || (line.haber.gt(0) && line.debe.isZero()))) {
      throw fail();
    }
    const key = reversed ? `reverso:${id}` : id;
    const movement = pending.get(key);
    const transaccion = transactionByJournalId.get(asiento.asientoId);
    const expected = line.haber.gt(0) ? line.montoOriginal.negated() : line.montoOriginal;
    if ((scope.requireFunctionalMatch && !line.debe.minus(line.haber).eq(expected)) ||
      !movement || !transaccion || movement.currency !== scope.currency ||
      movement.at.getTime() !== asiento.fecha.getTime() ||
      !new Prisma.Decimal(movement.delta).eq(expected)) {
      throw fail();
    }
    pending.delete(key);
    transactionByMovementId.set(key, transaccion);
  }
  if (pending.size) throw fail();
  return transactionByMovementId;
}
