import { prisma } from '@/lib/prisma';
import { runWithTenantContext } from '@/lib/db/tenant-context';
import { seleccionarTenantsAnalytics } from './analytics-eligibility';
import { ejecutarJobAnalyticsNocturno, type ResumenJobAnalytics } from './analytics-nightly-job';
import { reclamarAnalytics } from './analytics-cursor-lease';
import { finalizarAnalytics } from './analytics-cursor-finalizar';
import type { VentanaAnalytics } from './analytics-ventana-cursor';

const cero = { clientesActualizados: 0, basketParesActualizados: 0, cohortesActualizadas: 0, churnClientesActualizados: 0 };
const opciones = { maxWait: 2000, timeout: 5000 };
export type ResultadoProgramado = typeof cero & {
  tenantId: string; estado: ResumenJobAnalytics['estado'] | 'omitido'; admitido: boolean;
  errores: string[]; duracionMs: number; etapas?: ResumenJobAnalytics['etapas'];
};

export async function ejecutarTenantAnalyticsProgramado(tenantId: string, ventana: VentanaAnalytics, deadline: number): Promise<ResultadoProgramado> {
  const inicio = Date.now();
  const base = (estado: ResultadoProgramado['estado'], admitido: boolean, errores: string[]): ResultadoProgramado =>
    ({ tenantId, estado, admitido, errores, ...cero, duracionMs: Date.now() - inicio });
  if (process.env.CRM_ANALYTICS_CRON_ENABLED !== 'true' || inicio >= deadline) return base('omitido', false, ['PRESUPUESTO']);
  let admitido = false;
  try {
    return await runWithTenantContext(tenantId, async () => {
      const lease = await prisma.$transaction(async tx => {
        const ahora = new Date();
        if (ahora.getTime() >= deadline || process.env.CRM_ANALYTICS_CRON_ENABLED !== 'true') return null;
        const licencia = await tx.tenantLicense.findFirst({
          where: { tenantId, activa: true, inicio: { lte: ahora }, expiracion: { gt: ahora } },
          orderBy: [{ inicio: 'desc' }, { tenantLicenseId: 'desc' }],
          select: { tenantId: true, tenantLicenseId: true, activa: true, inicio: true, expiracion: true,
            features: true, featureOverrides: true, plan: { select: { features: true } } },
        });
        if (!licencia || !seleccionarTenantsAnalytics([licencia], ahora).includes(tenantId)) return null;
        return reclamarAnalytics(tx, tenantId, ventana, ahora);
      }, opciones);
      if (!lease) return base('omitido', false, ['NO_ELEGIBLE']);
      admitido = true;
      let resumen: ResumenJobAnalytics;
      try { resumen = await ejecutarJobAnalyticsNocturno({ tenantId }); }
      catch { resumen = { ...cero, estado: 'fallo', errores: ['JOB'],
        etapas: { historial: 'omitida', rfm: 'omitida', basket: 'omitida', cohortes: 'omitida', churn: 'omitida' } }; }
      const confirmado = await prisma.$transaction(tx => finalizarAnalytics(tx, lease, new Date(), resumen), opciones);
      if (!confirmado) return base('fallo', true, ['LEASE']);
      const errores = Object.entries(resumen.etapas).filter(([, estado]) => estado === 'error').map(([nombre]) => nombre);
      if (resumen.estado === 'fallo' && !errores.length) errores.push('JOB');
      if (resumen.estado === 'ocupado') errores.push('LOCK');
      const efecto = resumen.estado === 'exito' || resumen.estado === 'parcial';
      return { ...base(resumen.estado, true, errores), etapas: resumen.etapas,
        ...(efecto ? { clientesActualizados: resumen.clientesActualizados, basketParesActualizados: resumen.basketParesActualizados,
          cohortesActualizadas: resumen.cohortesActualizadas, churnClientesActualizados: resumen.churnClientesActualizados } : cero) };
    });
  } catch {
    // El lease puede recuperarse si la finalización falla; no inventar éxito ni exponer SQL.
    return base('fallo', admitido, ['CURSOR']);
  }
}
