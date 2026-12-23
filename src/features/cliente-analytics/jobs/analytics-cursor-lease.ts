import { randomUUID } from 'node:crypto';
import type { Prisma } from '@/generated/prisma/client';
import { getTenantContext } from '@/lib/db/tenant-context';
import { convertirVentanaAnalytics, cursorElegible, MAX_INTENTOS_ANALYTICS, type VentanaAnalytics } from './analytics-ventana-cursor';

export const LEASE_ANALYTICS_MS = 45_000;
export type LeaseAnalytics = { tenantId: string; jornada: string; intento: number; leaseToken: string; leaseVence: Date };

/** Admisión transaccional breve por empresa. Job nocturno conserva su propio lock y timeout 32s. */
export async function reclamarAnalytics(tx: Prisma.TransactionClient, tenantId: string,
  ventana: VentanaAnalytics, ahora: Date): Promise<LeaseAnalytics | null> {
  if (process.env.CRM_ANALYTICS_CRON_ENABLED !== 'true') return null;
  if (!tenantId || getTenantContext()?.tenantId !== tenantId) throw new Error('Contexto analytics inválido');
  const canonica = convertirVentanaAnalytics(ahora);
  if (!canonica || canonica.jornada !== ventana.jornada || ahora.getTime() + 33_000 > canonica.fin.getTime()) return null;
  await tx.analyticsCronCursor.createMany({ data: { tenantId }, skipDuplicates: true });
  await tx.$queryRaw`SELECT "tenantId" FROM "crm_analytics_cursor" WHERE "tenantId" = ${tenantId} FOR UPDATE`;
  const cursor = await tx.analyticsCronCursor.findUniqueOrThrow({ where: { tenantId } });
  if (!cursorElegible(cursor, canonica, ahora)) return null;

  let fallos = cursor.fallosConsecutivos;
  let ultimaFinalizacion = cursor.ultimaFinalizacionEn;
  if (cursor.estado === 'EN_PROCESO' && cursor.jornada) {
    const cambio = await tx.analyticsCronEjecucion.updateMany({
      where: { tenantId, jornada: cursor.jornada, intento: cursor.intentos, estado: 'EN_PROCESO' },
      data: { estado: 'EXPIRADO', finalizadoEn: ahora },
    });
    if (cambio.count !== 1) throw new Error('Historial analytics en conflicto');
    fallos = Math.min(2147483647, fallos + 1);
    ultimaFinalizacion = ahora;
    if (cursor.jornada === canonica.jornada && cursor.intentos >= MAX_INTENTOS_ANALYTICS) {
      await tx.analyticsCronCursor.update({ where: { tenantId }, data: {
        estado: 'AGOTADO', leaseToken: null, leaseVence: null, proximoIntentoEn: null,
        fallosConsecutivos: fallos, alertaPendiente: true, ultimaFinalizacionEn: ahora,
      } });
      return null;
    }
  }
  const intento = cursor.jornada === canonica.jornada ? cursor.intentos + 1 : 1;
  const leaseToken = randomUUID(), leaseVence = new Date(ahora.getTime() + LEASE_ANALYTICS_MS);
  await tx.analyticsCronCursor.update({ where: { tenantId }, data: {
    jornada: canonica.jornada, estado: 'EN_PROCESO', intentos: intento, ultimoIntentoEn: ahora,
    proximoIntentoEn: null, leaseToken, leaseVence, fallosConsecutivos: fallos,
    alertaPendiente: cursor.alertaPendiente || fallos >= 2, ultimaFinalizacionEn: ultimaFinalizacion,
  } });
  await tx.analyticsCronEjecucion.create({ data: { tenantId, jornada: canonica.jornada, intento, iniciadoEn: ahora } });
  return { tenantId, jornada: canonica.jornada, intento, leaseToken, leaseVence };
}
