import type { Prisma } from '@/generated/prisma/client';
import { getTenantContext } from '@/lib/db/tenant-context';

/** Serializa encolado y simulación en la misma fila, incluso con transacciones distintas. */
export async function lockEventoOutbox(tx: Prisma.TransactionClient, tenantId: string, id: string): Promise<void> {
  if (!tenantId || getTenantContext()?.tenantId !== tenantId) throw new Error('Contexto de evento inválido');
  await tx.$queryRaw`SELECT "id" FROM "crm_evento_lealtad_outbox"
    WHERE "tenantId" = ${tenantId} AND "id" = ${id} FOR UPDATE`;
}
