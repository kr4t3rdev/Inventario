import { MAX_TENANTS_POR_EJECUCION, ordenarCandidatosAnalytics, type CursorAnalytics, type VentanaAnalytics } from './analytics-ventana-cursor';
import { ejecutarTenantAnalyticsProgramado, type ResultadoProgramado } from './analytics-tenant-programado';

const cero = { clientesActualizados: 0, basketParesActualizados: 0, cohortesActualizadas: 0, churnClientesActualizados: 0 };

/** Invocación bounded: próximos tenants provienen del cursor durable, no del orden fijo de licencias. */
export async function ejecutarAnalyticsProgramado(tenantIds: string[], cursores: CursorAnalytics[], ventana: VentanaAnalytics, deadline: number) {
  const inicio = Date.now();
  const orden = ordenarCandidatosAnalytics(tenantIds, cursores, ventana, new Date(inicio));
  const resultados: ResultadoProgramado[] = [];
  for (const tenantId of orden.slice(0, MAX_TENANTS_POR_EJECUCION)) {
    if (Date.now() >= deadline || Date.now() + 33_000 > ventana.fin.getTime() || process.env.CRM_ANALYTICS_CRON_ENABLED !== 'true') break;
    resultados.push(await ejecutarTenantAnalyticsProgramado(tenantId, ventana, deadline));
  }
  const admitidos = resultados.filter(r => r.admitido).length, noAdmitidos = orden.length - admitidos;
  const totales = resultados.reduce((s, r) => ({
    clientesActualizados: s.clientesActualizados + r.clientesActualizados,
    basketParesActualizados: s.basketParesActualizados + r.basketParesActualizados,
    cohortesActualizadas: s.cohortesActualizadas + r.cohortesActualizadas,
    churnClientesActualizados: s.churnClientesActualizados + r.churnClientesActualizados,
  }), cero);
  const ok = noAdmitidos === 0 && resultados.every(r => r.estado === 'exito');
  const huboResultado = resultados.some(r => r.estado === 'exito' || r.estado === 'parcial');
  const status = ok ? 200 : huboResultado ? 207 : resultados.some(r => r.estado === 'fallo') ? 500 : 503;
  return { status, resultados, admitidos, noAdmitidos, ...totales, duracionMs: Date.now() - inicio };
}
