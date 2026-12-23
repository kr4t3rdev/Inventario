import { prisma } from '@/lib/prisma';
import { getTenantContext } from '@/lib/db/tenant-context';
import { ActionError } from '@/lib/server-actions/types';
import { adquirirLockAnalytics, ejecutarJobAnalyticsNocturno } from './analytics-nightly-job';

const ENTIDAD = 'CRM_ANALYTICS_MANUAL';
const PAUSA_MS = 5 * 60_000;

export async function ejecutarJobAnalyticsManual(tenantId: string, usuarioId: string) {
  const contexto = getTenantContext();
  if (!tenantId || !usuarioId || (contexto && contexto.tenantId !== tenantId)) {
    throw new ActionError('No hay un contexto válido para recalcular la analítica.', 'FORBIDDEN');
  }

  // Confirma la admisión antes de calcular: incluso un rollback o reinicio conserva la pausa.
  const scope = { entidad: ENTIDAD, entidadId: tenantId };
  const auditoria = await prisma.$transaction(async tx => {
    const lock = await adquirirLockAnalytics(tx, tenantId);
    if (!lock?.locked) throw new ActionError('Hay un recálculo en curso.', 'ANALYTICS_BUSY');
    const reciente = await tx.auditLog.findFirst({
      where: { ...scope, createdAt: { gt: new Date(lock.ahora.getTime() - PAUSA_MS) } },
      select: { id: true },
    });
    if (reciente) throw new ActionError('Espera cinco minutos entre recálculos.', 'ANALYTICS_COOLDOWN');
    return tx.auditLog.create({
      data: { ...scope, usuarioId, accion: 'EXECUTE', createdAt: lock.ahora, detalles: { tenantId, estado: 'iniciada' } },
      select: { id: true },
    });
  }, { isolationLevel: 'ReadCommitted', maxWait: 2000, timeout: 3000 });

  const { errores, ...resumen } = await ejecutarJobAnalyticsNocturno({ tenantId });
  await prisma.auditLog.update({
    where: { ...scope, id: auditoria.id },
    data: { detalles: { tenantId, estado: resumen.estado, etapas: resumen.etapas } },
  });
  return { ...resumen, errores: errores.length
    ? [resumen.estado === 'ocupado' ? 'Hay un recálculo en curso.' : 'No se pudieron completar todas las etapas.']
    : [] };
}
