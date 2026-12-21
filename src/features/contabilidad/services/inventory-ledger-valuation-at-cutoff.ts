import { Prisma } from '@/generated/prisma/client';

const Decimal = Prisma.Decimal.clone({ precision: 80 });

/**
 * @description Lee la valoración de inventario del mayor en moneda funcional.
 * @param tx - Transacción que comparte la instantánea con el auxiliar de inventario.
 * @param scope - Tenant y fecha de corte exclusiva.
 * @returns Saldo de la cuenta de inventario como importe decimal exacto.
 */
export async function readInventoryLedgerValuationAtCutoff(
  tx: {
    tenantAccountingPolicy: Pick<Prisma.TransactionClient['tenantAccountingPolicy'], 'findUnique'>;
    cuentaRolTenant: Pick<Prisma.TransactionClient['cuentaRolTenant'], 'findUnique'>;
    asientoLinea: Pick<Prisma.TransactionClient['asientoLinea'], 'aggregate'>;
  },
  scope: { tenantId: string; cutoff: Date },
) {
  const { tenantId, cutoff } = scope;
  const fail = () => new Error('Valor del inventario no verificable en el libro mayor');
  if (!tenantId.trim() || !Number.isFinite(cutoff.getTime())) throw fail();
  const [policy, role] = await Promise.all([
    tx.tenantAccountingPolicy.findUnique({
      where: { tenantId },
      select: { functionalCurrencyCode: true },
    }),
    tx.cuentaRolTenant.findUnique({
      where: { tenantId_rol: { tenantId, rol: 'INVENTARIOS' } },
      select: { cuentaId: true, cuenta: { select: { tipo: true, naturaleza: true } } },
    }),
  ]);
  if (!policy?.functionalCurrencyCode || role?.cuenta.tipo !== 'ACTIVO' ||
    role.cuenta.naturaleza !== 'DEUDORA') throw fail();

  const { _sum } = await tx.asientoLinea.aggregate({
    where: {
      tenantId,
      cuentaId: role.cuentaId,
      cuenta: { tenantId },
      asiento: {
        tenantId,
        fecha: { lt: cutoff },
        OR: [{ estado: 'CONTABILIZADO' }, { estado: 'ANULADO', revertidoPorId: { not: null } }],
      },
    },
    _sum: { debe: true, haber: true },
  });
  const amount = new Decimal(_sum.debe ?? 0).minus(_sum.haber ?? 0);
  if (!amount.isFinite() || amount.lt(0)) throw fail();
  return { accountId: role.cuentaId, currency: policy.functionalCurrencyCode, amount: amount.toFixed() };
}
