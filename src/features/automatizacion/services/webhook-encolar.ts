import type { Prisma } from '@/generated/prisma/client';
import { getTenantContext } from '@/lib/db/tenant-context';
import { proyectarEventoExterno } from './evento-externo';
import { claveEntrega } from './webhook-v1-seguridad';
import { urlWebhookValida } from './webhook-destino';
import { lockEventoOutbox } from './outbox-evento-lock';

export type EncolarEntrega = { tenantId: string; eventoId: string; ahora: Date };

/** Solo destinos nuevos aprobados ANTES del hecho; sin backfill, legacy ni entrega. */
export async function encolarEntregasCrm(tx: Prisma.TransactionClient, input: EncolarEntrega, autorizado: boolean): Promise<number> {
  if (process.env.CRM_LOYALTY_DELIVERY_ENABLED !== 'true' || !autorizado) return 0;
  const { tenantId, eventoId, ahora } = input;
  if (!tenantId || getTenantContext()?.tenantId !== tenantId || !Number.isFinite(ahora.getTime())) throw new Error('Contexto de entrega inválido');
  await lockEventoOutbox(tx, tenantId, eventoId);
  const evento = await tx.eventoLealtadOutbox.findFirst({ where: { tenantId, id: eventoId, estado: 'RETENIDO' } });
  if (!evento || evento.estado !== 'RETENIDO') return 0;
  if (evento.tenantId !== tenantId || evento.id !== eventoId || evento.ocurridoEn > ahora) throw new Error('Evento de entrega inválido');
  proyectarEventoExterno(evento);
  const destinos = await tx.destinoWebhookCrm.findMany({
    where: { tenantId, activo: true, aprobadoPor: { not: null }, aprobadoEn: { lte: evento.ocurridoEn }, eventos: { has: evento.tipo } },
    select: { destinoId: true, url: true, aprobadoEn: true, aprobadoPor: true },
    orderBy: { destinoId: 'asc' },
  });
  const data = destinos.flatMap(d => {
    if (!d.aprobadoPor?.trim() || !d.aprobadoEn || d.aprobadoEn > evento.ocurridoEn) return [];
    try { urlWebhookValida(d.url); } catch { return []; }
    return [{ tenantId, destinoId: d.destinoId, eventoId, id: claveEntrega(tenantId, d.destinoId, eventoId), proximoIntento: ahora }];
  });
  if (!data.length) return 0;
  return (await tx.entregaWebhookCrm.createMany({ data, skipDuplicates: true })).count;
}
