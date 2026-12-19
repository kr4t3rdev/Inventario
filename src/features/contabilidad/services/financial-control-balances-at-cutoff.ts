import { Prisma } from '@/generated/prisma/client';

const Decimal = Prisma.Decimal.clone({ precision: 80 });

const CONTROL_ROLES = [
  { role: 'CAJA_PRINCIPAL', tipo: 'ACTIVO', naturaleza: 'DEUDORA' },
  { role: 'CXC_CLIENTES', tipo: 'ACTIVO', naturaleza: 'DEUDORA' },
  { role: 'CXP_PROVEEDORES', tipo: 'PASIVO', naturaleza: 'ACREEDORA' },
  { role: 'DEUDAS_RECIBIDAS', tipo: 'PASIVO', naturaleza: 'ACREEDORA' },
  { role: 'CAPITAL_SOCIAL', tipo: 'PATRIMONIO', naturaleza: 'ACREEDORA' },
  { role: 'ANTICIPOS_CLIENTES', tipo: 'PASIVO', naturaleza: 'ACREEDORA' },
  { role: 'PRESTAMOS_OTORGADOS', tipo: 'ACTIVO', naturaleza: 'DEUDORA' },
  { role: 'ANTICIPOS_PROVEEDORES', tipo: 'ACTIVO', naturaleza: 'DEUDORA' },
  { role: 'RESULTADOS_ACUMULADOS', tipo: 'PATRIMONIO', naturaleza: 'ACREEDORA' },
  { role: 'RESULTADO_PERIODO', tipo: 'PATRIMONIO', naturaleza: 'ACREEDORA' },
] as const;

export type FinancialControlRole = (typeof CONTROL_ROLES)[number]['role'];

export interface FinancialControlBalanceAtCutoff {
  role: FinancialControlRole;
  accountId: string;
  amount: string;
}

/**
 * @description Reconstruye CxC, CxP, deuda y capital desde asientos al corte.
 * @param tx - Cliente transaccional compartido por la captura contable.
 * @param scope - Tenant y límite superior exclusivo del período.
 * @returns Saldos funcionales por cuenta de control.
 */
export async function readFinancialControlBalancesAtCutoffInTransaction(
  tx: Pick<Prisma.TransactionClient, 'cuentaRolTenant' | 'asientoLinea'>,
  scope: { tenantId: string; cutoff: Date },
): Promise<FinancialControlBalanceAtCutoff[]> {
  const fail = () => new Error('Saldos auxiliares no verificables al corte');
  if (!scope.tenantId.trim() || !Number.isFinite(scope.cutoff.getTime())) throw fail();

  const roles = await tx.cuentaRolTenant.findMany({
    where: { tenantId: scope.tenantId, rol: { in: CONTROL_ROLES.map(({ role }) => role) } },
    select: {
      rol: true,
      cuentaId: true,
      cuenta: { select: { tipo: true, naturaleza: true } },
    },
  });
  if (roles.length !== CONTROL_ROLES.length) throw fail();
  if (new Set(roles.map(({ cuentaId }) => cuentaId)).size !== roles.length) throw fail();

  const balances = await Promise.all(CONTROL_ROLES.map(async (definition) => {
    const matches = roles.filter(({ rol }) => rol === definition.role);
    if (matches.length !== 1) throw fail();
    const [account] = matches;
    if (account.cuenta.tipo !== definition.tipo ||
      account.cuenta.naturaleza !== definition.naturaleza) throw fail();

    const { _sum } = await tx.asientoLinea.aggregate({
      where: {
        tenantId: scope.tenantId,
        cuentaId: account.cuentaId,
        cuenta: { tenantId: scope.tenantId },
        asiento: {
          tenantId: scope.tenantId,
          fecha: { lt: scope.cutoff },
          OR: [
            { estado: 'CONTABILIZADO' },
            { estado: 'ANULADO', revertidoPorId: { not: null } },
          ],
        },
      },
      _sum: { debe: true, haber: true },
    });
    const debit = new Decimal(_sum.debe ?? 0);
    const credit = new Decimal(_sum.haber ?? 0);
    const amount = definition.naturaleza === 'DEUDORA'
      ? debit.minus(credit)
      : credit.minus(debit);
    const allowsLoss = definition.role === 'RESULTADO_PERIODO' ||
      definition.role === 'RESULTADOS_ACUMULADOS';
    if (!amount.isFinite() || (!allowsLoss && amount.lt(0))) throw fail();
    return { role: definition.role, accountId: account.cuentaId, amount: amount.toFixed() };
  }));

  return balances;
}
