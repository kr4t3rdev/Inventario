import type { Prisma } from '@/generated/prisma/client';
import { ActionError } from '@/lib/server-actions';

/** @description Shared transaction lock for shift writers. Always acquire before inventory/credit effects. */
export async function lockShiftRow(tx: Prisma.TransactionClient, tenantId: string, turnoId: string) {
  await tx.$queryRaw`
    SELECT "id" FROM "turnos_punto_venta"
    WHERE "id" = ${turnoId} AND "tenantId" = ${tenantId}
    FOR NO KEY UPDATE
  `;
}

/** @description Validate live tenant, POS and open status under the shared row lock. */
export async function requireOpenShift(tx: Prisma.TransactionClient, tenantId: string, turnoId: string, puntoDeVentaId?: string) {
  await lockShiftRow(tx, tenantId, turnoId);
  const turno = await tx.turnoPuntoVenta.findFirst({ where: { id: turnoId, tenantId } });
  if (!turno || (puntoDeVentaId && turno.puntoDeVentaId !== puntoDeVentaId)) {
    throw new ActionError('Turno no encontrado en el punto de venta', 'NOT_FOUND');
  }
  if (turno.estado !== 'ABIERTO') throw new ActionError('El turno ya está cerrado', 'CONFLICT');
  return turno;
}
