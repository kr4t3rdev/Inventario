import { runWithTenantContext } from '@/lib/db/tenant-context';
import { ejecutarJobAnalyticsNocturno, type ResumenJobAnalytics } from './analytics-nightly-job';

type ResultadoTenant = Omit<ResumenJobAnalytics, 'estado' | 'etapas'> & {
  tenantId: string;
  estado: ResumenJobAnalytics['estado'] | 'omitido';
  etapas?: ResumenJobAnalytics['etapas'];
  duracionMs: number;
};

const cero = { clientesActualizados: 0, basketParesActualizados: 0, cohortesActualizadas: 0, churnClientesActualizados: 0 };

/** Solo procesa IDs previamente autorizados por el resolvedor de licencias. */
export async function ejecutarAnalyticsPorTenant(tenantIds: string[], deadline: number) {
  const inicio = Date.now();
  const resultados: ResultadoTenant[] = [];
  for (const tenantId of new Set(tenantIds)) {
    const comienzo = Date.now();
    if (comienzo >= deadline) {
      resultados.push({ tenantId, estado: 'omitido', ...cero, duracionMs: 0, errores: ['PRESUPUESTO'] });
      continue;
    }
    try {
      const resumen = await runWithTenantContext(tenantId, () => ejecutarJobAnalyticsNocturno({ tenantId }));
      const { estado, etapas, clientesActualizados, basketParesActualizados, cohortesActualizadas, churnClientesActualizados } = resumen;
      const errores = Object.entries(etapas).filter(([, status]) => status === 'error').map(([stage]) => stage);
      if (estado === 'fallo' && errores.length === 0) errores.push('TRANSACCION');
      if (estado === 'ocupado') errores.push('LOCK');
      const confirmado = estado === 'exito' || estado === 'parcial';
      resultados.push({ tenantId, estado, etapas, duracionMs: Date.now() - comienzo, errores,
        ...(confirmado ? { clientesActualizados, basketParesActualizados, cohortesActualizadas, churnClientesActualizados } : cero) });
    } catch {
      // No devolver mensajes SQL, credenciales, rutas ni datos de clientes al scheduler.
      resultados.push({ tenantId, estado: 'fallo', ...cero, duracionMs: Date.now() - comienzo, errores: ['JOB'] });
    }
  }

  const totales = resultados.reduce((sum, r) => ({
    clientesActualizados: sum.clientesActualizados + r.clientesActualizados,
    basketParesActualizados: sum.basketParesActualizados + r.basketParesActualizados,
    cohortesActualizadas: sum.cohortesActualizadas + r.cohortesActualizadas,
    churnClientesActualizados: sum.churnClientesActualizados + r.churnClientesActualizados,
  }), cero);
  const todosOk = resultados.every(r => r.estado === 'exito');
  const huboResultado = resultados.some(r => r.estado === 'exito' || r.estado === 'parcial');
  const status = todosOk ? 200 : huboResultado ? 207 : resultados.some(r => r.estado === 'fallo') ? 500 : 503;
  return { status, resultados, ...totales, duracionMs: Date.now() - inicio };
}
