import type { Prisma } from '@/generated/prisma/client';
import { ActionError } from '@/lib/server-actions';

/** @description Never attach an employee from another tenant to a shift. */
export async function requireShiftEmployee(db: Pick<Prisma.TransactionClient, 'empleado'>, tenantId: string, empleadoId?: string | null) {
  if (!empleadoId) return;
  if (!await db.empleado.findFirst({ where: { empleadoId, tenantId }, select: { empleadoId: true } })) {
    throw new ActionError('Empleado no encontrado', 'NOT_FOUND');
  }
}
