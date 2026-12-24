import type { Prisma } from '@/generated/prisma/client';
import { prisma } from '@/lib/prisma';
import { ActionError } from '@/lib/server-actions/types';
import { acquireAccountingTenantLock } from '@/features/contabilidad/services/accounting-tenant-lock-service';

const include = { empleado: { select: {
  nombre: true, apellido: true, cargo: true, salarioBases: true,
} } } as const;

/** Serializa las generaciones automáticas web/API; las nóminas históricas o
 * complementarias de un empleado se conservan intactas y no se duplican. */
export async function createOrGetPayroll(
  data: Prisma.PagosalarioUncheckedCreateInput, forceRecalculate: boolean,
) {
  return prisma.$transaction(async tx => {
    await acquireAccountingTenantLock(tx, data.tenantId);
    const existing = await tx.pagosalario.findMany({ where: {
      tenantId: data.tenantId, periodo: data.periodo, empleadoId: data.empleadoId,
    }, include });
    if (existing.length) {
      if (forceRecalculate) throw new ActionError(
        'La nómina existente debe eliminarse mediante el flujo de reversión antes de recalcular',
        'FINANCIAL_REVERSAL_REQUIRED',
      );
      return { payrolls: existing, created: false };
    }
    return { payrolls: [await tx.pagosalario.create({ data, include })], created: true };
  });
}
