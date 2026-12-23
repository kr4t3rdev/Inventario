import type { Prisma } from '@/generated/prisma/client';
import { getTenantContext } from '@/lib/db/tenant-context';
import { decidirEntrega, type IntentoWebhook } from './webhook-reintento';

export type FinalizarEntrega = IntentoWebhook & { tenantId: string; id: string; leaseToken: string };

/** Solo confirma resultado observado del intento mientras el lease sigue vigente. */
export async function finalizarEntregaCrm(tx: Prisma.TransactionClient, input: FinalizarEntrega): Promise<boolean> {
  const { tenantId, id, leaseToken, ahora, intento, status } = input;
  if (!tenantId || getTenantContext()?.tenantId !== tenantId || !/^crm-delivery-v1-[a-f0-9]{64}$/.test(id) ||
    !leaseToken || !Number.isFinite(ahora.getTime())) throw new Error('Contexto de entrega inválido');
  const decision = decidirEntrega(input);
  const cambio = await tx.entregaWebhookCrm.updateMany({
    where: { tenantId, id, estado: 'EN_PROCESO', leaseToken, leaseVence: { gt: ahora }, intentos: intento },
    data: {
      estado: decision.estado,
      enviadoEn: decision.estado === 'ENVIADO' ? ahora : null,
      terminalEn: decision.estado === 'FALLO_TERMINAL' ? ahora : null,
      motivo: decision.estado === 'FALLO_TERMINAL' ? decision.motivo : null,
      proximoIntento: decision.estado === 'REINTENTO' ? decision.proximoIntento : null,
      leaseToken: null, leaseVence: null, ultimoStatus: status ?? null,
    },
  });
  return cambio.count === 1;
}
