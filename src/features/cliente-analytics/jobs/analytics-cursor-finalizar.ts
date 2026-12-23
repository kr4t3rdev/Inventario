import type { Prisma } from '@/generated/prisma/client';
import { getTenantContext } from '@/lib/db/tenant-context';
import type { LeaseAnalytics } from './analytics-cursor-lease';
import type { ResumenJobAnalytics } from './analytics-nightly-job';
import { MAX_INTENTOS_ANALYTICS } from './analytics-ventana-cursor';

/** CAS del mismo lease; resultados y cursor se confirman juntos, sin errores libres o PII. */
export async function finalizarAnalytics(tx: Prisma.TransactionClient, lease: LeaseAnalytics,
  ahora: Date, resumen: ResumenJobAnalytics): Promise<boolean> {
  const { tenantId, jornada, intento, leaseToken } = lease;
  const fin = new Date(jornada + 'T10:00:00Z');
  if (!tenantId || getTenantContext()?.tenantId !== tenantId || !Number.isFinite(ahora.getTime()) ||
    !Number.isFinite(fin.getTime()) || !leaseToken || !Number.isInteger(intento) || intento < 1 || intento > MAX_INTENTOS_ANALYTICS) {
    throw new Error('Contexto analytics inválido');
  }
  const scope = { tenantId, jornada, estado: 'EN_PROCESO', intentos: intento, leaseToken, leaseVence: { gt: ahora } };
  const cursor = await tx.analyticsCronCursor.findFirst({ where: scope });
  if (!cursor) return false;
  const exito = resumen.estado === 'exito', confirmado = exito || resumen.estado === 'parcial';
  if (!['exito','parcial','fallo','ocupado'].includes(resumen.estado)) throw new Error('Resultado analytics inválido');
  const counts = {
    clientesActualizados: confirmado ? resumen.clientesActualizados : 0,
    basketParesActualizados: confirmado ? resumen.basketParesActualizados : 0,
    cohortesActualizadas: confirmado ? resumen.cohortesActualizadas : 0,
    churnClientesActualizados: confirmado ? resumen.churnClientesActualizados : 0,
  };
  if (Object.values(counts).some(n => !Number.isInteger(n) || n < 0 || n > 2147483647)) throw new Error('Resultado analytics inválido');
  const proximoIntentoEn = new Date(ahora.getTime() + (intento === 1 ? 60_000 : 300_000));
  const reintenta = !exito && intento < MAX_INTENTOS_ANALYTICS && proximoIntentoEn.getTime() + 33_000 <= fin.getTime();
  const fallos = exito ? 0 : Math.min(2147483647, cursor.fallosConsecutivos + 1);
  const cambio = await tx.analyticsCronCursor.updateMany({
    where: scope,
    data: { estado: exito ? 'COMPLETO' : reintenta ? 'REINTENTO' : 'AGOTADO', leaseToken: null, leaseVence: null,
      proximoIntentoEn: reintenta ? proximoIntentoEn : null, ultimaFinalizacionEn: ahora, fallosConsecutivos: fallos,
      alertaPendiente: !exito && (cursor.alertaPendiente || fallos >= 2 || !reintenta) },
  });
  if (cambio.count !== 1) return false;
  const historial = await tx.analyticsCronEjecucion.updateMany({
    where: { tenantId, jornada, intento, estado: 'EN_PROCESO' },
    data: { estado: resumen.estado.toUpperCase(), finalizadoEn: ahora, ...counts },
  });
  if (historial.count !== 1) throw new Error('Historial analytics en conflicto');
  return true;
}
