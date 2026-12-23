import { randomUUID } from 'node:crypto';
import type { Prisma } from '@/generated/prisma/client';
import { getTenantContext } from '@/lib/db/tenant-context';
import { MAX_INTENTOS_WEBHOOK } from './webhook-reintento';

export const LEASE_WEBHOOK_MS = 30_000;
export type LeaseEntrega = { id: string; destinoId: string; eventoId: string; intentos: number; leaseToken: string; leaseVence: Date };

/** Invocar en transacción breve. FIFO por destino según orden durable de encolado. */
export async function reclamarEntregaCrm(tx: Prisma.TransactionClient, tenantId: string, ahora: Date, autorizado: boolean): Promise<LeaseEntrega | null> {
  if (!autorizado || process.env.CRM_LOYALTY_DELIVERY_ENABLED !== 'true') return null;
  if (!tenantId || getTenantContext()?.tenantId !== tenantId || !Number.isFinite(ahora.getTime())) {
    throw new Error('Contexto de entrega inválido');
  }
  await tx.entregaWebhookCrm.updateMany({
    where: { tenantId, estado: 'EN_PROCESO', intentos: MAX_INTENTOS_WEBHOOK, leaseVence: { lte: ahora } },
    data: { estado: 'FALLO_TERMINAL', motivo: 'LEASE_AGOTADO', terminalEn: ahora, leaseToken: null, leaseVence: null },
  });
  const [fila] = await tx.$queryRaw<Array<Omit<LeaseEntrega, 'leaseToken' | 'leaseVence'>>>`
    SELECT e."id", e."destinoId", e."eventoId", e."intentos" FROM "crm_webhook_entrega" e
    WHERE e."tenantId" = ${tenantId} AND e."intentos" < ${MAX_INTENTOS_WEBHOOK}
      AND ((e."estado" IN ('PENDIENTE','REINTENTO') AND e."proximoIntento" <= (${ahora}::timestamptz AT TIME ZONE 'UTC'))
        OR (e."estado" = 'EN_PROCESO' AND e."leaseVence" <= (${ahora}::timestamptz AT TIME ZONE 'UTC')))
      AND NOT EXISTS (SELECT 1 FROM "crm_webhook_entrega" previo
        WHERE previo."tenantId" = e."tenantId" AND previo."destinoId" = e."destinoId"
          AND previo."estado" IN ('PENDIENTE','REINTENTO','EN_PROCESO')
          AND (previo."createdAt", previo."id") < (e."createdAt", e."id"))
    ORDER BY e."createdAt", e."id" LIMIT 1 FOR UPDATE OF e SKIP LOCKED
  `;
  if (!fila) return null;
  const leaseToken = randomUUID(), leaseVence = new Date(ahora.getTime() + LEASE_WEBHOOK_MS);
  await tx.entregaWebhookCrm.update({ where: { tenantId_id: { tenantId, id: fila.id } },
    data: { estado: 'EN_PROCESO', intentos: { increment: 1 }, proximoIntento: null, leaseToken, leaseVence } });
  return { ...fila, intentos: fila.intentos + 1, leaseToken, leaseVence };
}
