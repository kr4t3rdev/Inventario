import type { Prisma } from '@/generated/prisma/client';
import { ActionError } from '@/lib/server-actions';
import { acquireAccountingTenantLock } from '@/features/contabilidad/services/accounting-tenant-lock-service';
import { APPLIED_EXPENSE_RECONCILIATION_STATES } from '@/features/contabilidad/domain/expense-reconciliation-states';

/** All ordinary payroll mutations follow accounting tenant lock → document row. */
export async function lockPayrollMutation(tx: Prisma.TransactionClient, tenantId: string, pgId: string) {
  await acquireAccountingTenantLock(tx, tenantId);
  await tx.$queryRaw`
    SELECT "pgId" FROM "Pagosalario" WHERE "pgId" = ${pgId} AND "tenantId" = ${tenantId} FOR UPDATE
  `;
}

type PayrollMoney = {
  empleadoId?: string; salario?: number; bonificaciones?: number | null; deducciones?: number | null;
  horasExtrasHoras?: number; montoHorasExtras?: number;
};

/** Monetary and employee edits to an already applied payment require explicit correction. */
export async function assertPayrollEditAllowed(
  tx: Prisma.TransactionClient, tenantId: string, pgId: string, current: PayrollMoney, next: PayrollMoney,
): Promise<void> {
  const monetaryFields = ['salario', 'bonificaciones', 'deducciones', 'horasExtrasHoras', 'montoHorasExtras'] as const;
  const changes = (next.empleadoId !== undefined && next.empleadoId !== current.empleadoId) ||
    monetaryFields.some(field => next[field] !== undefined && (next[field] ?? 0) !== (current[field] ?? 0));
  if (!changes) return;
  const payment = await tx.reconciliacionGasto.findFirst({
    where: { tenantId, tipoGasto: 'salario', OR: [{ pgId }, { referenciaId: pgId }], estado: { in: [...APPLIED_EXPENSE_RECONCILIATION_STATES] } },
    select: { reconciliacionId: true },
  });
  if (payment) throw new ActionError('La nómina tiene pagos aplicados; requiere una corrección explícita', 'NOMINA_PAGADA');
}
