import type { Prisma } from '@/generated/prisma/client';
import { getTenantContext } from '@/lib/db/tenant-context';
import type { LeaseEntrega } from './webhook-lease';
import { tieneLicenciaWebhook } from './webhook-licencia';
import { proyectarEventoExterno } from './evento-externo';
import { claveEntrega } from './webhook-v1-seguridad';
import { urlWebhookValida } from './webhook-destino';

export const MARGEN_ENVIO_MS = 11_000;
export type PreparacionEntrega = { estado: 'DETENIDO' | 'LEASE_NO_VIGENTE' | 'CONFIGURACION' } |
  { estado: 'LISTO'; url: string; secretRef: string; versionDestino: number; clave: string; cuerpo: Buffer };

/** Revalidar en una transacción breve antes y después de resolver el secreto externo. */
export async function prepararEntregaCrm(tx: Prisma.TransactionClient, tenantId: string, lease: LeaseEntrega, ahora: Date): Promise<PreparacionEntrega> {
  if (process.env.CRM_LOYALTY_DELIVERY_ENABLED !== 'true') return { estado: 'DETENIDO' };
  if (!tenantId || getTenantContext()?.tenantId !== tenantId || !Number.isFinite(ahora.getTime())) throw new Error('Contexto de entrega inválido');
  const margen = new Date(ahora.getTime() + MARGEN_ENVIO_MS);
  const fila = await tx.entregaWebhookCrm.findFirst({
    where: { tenantId, id: lease.id, destinoId: lease.destinoId, eventoId: lease.eventoId, estado: 'EN_PROCESO',
      leaseToken: lease.leaseToken, intentos: lease.intentos, leaseVence: { gt: margen } },
    include: { destino: true, evento: true },
  });
  if (!fila || fila.tenantId !== tenantId || fila.leaseToken !== lease.leaseToken || !fila.leaseVence || fila.leaseVence <= margen) {
    return { estado: 'LEASE_NO_VIGENTE' };
  }
  const { destino, evento } = fila;
  if (!await tieneLicenciaWebhook(tx, tenantId, ahora) || evento.tenantId !== tenantId || evento.id !== lease.eventoId ||
    evento.estado !== 'RETENIDO' || destino.tenantId !== tenantId || destino.destinoId !== lease.destinoId ||
    !destino.activo || !destino.aprobadoPor?.trim() || !destino.aprobadoEn || destino.aprobadoEn > evento.ocurridoEn ||
    !destino.eventos.includes(evento.tipo) || !/^[A-Za-z0-9_-]{1,128}$/.test(destino.secretRef)) return { estado: 'CONFIGURACION' };
  try {
    const clave = claveEntrega(tenantId, destino.destinoId, evento.id);
    if (clave !== fila.id || clave !== lease.id) return { estado: 'CONFIGURACION' };
    const url = urlWebhookValida(destino.url).href;
    const cuerpo = Buffer.from(JSON.stringify(proyectarEventoExterno(evento)), 'utf8');
    return { estado: 'LISTO', url, secretRef: destino.secretRef, versionDestino: destino.updatedAt.getTime(), clave, cuerpo };
  } catch {
    return { estado: 'CONFIGURACION' };
  }
}
