/** Cron de analítica: desactivado salvo habilitación explícita, sin scheduling aquí. */
import { timingSafeEqual } from 'node:crypto';
import { NextResponse } from 'next/server';
import { prismaPlatform } from '@/lib/db/platform-prisma';
import { seleccionarTenantsAnalytics } from '@/features/cliente-analytics/jobs/analytics-eligibility';
import { ejecutarAnalyticsProgramado } from '@/features/cliente-analytics/jobs/analytics-programado';
import { convertirVentanaAnalytics, type CursorAnalytics } from '@/features/cliente-analytics/jobs/analytics-ventana-cursor';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

function autorizado(request: Request): boolean {
  const secret = process.env.CRON_SECRET;
  const auth = request.headers.get('authorization');
  if (!secret || !auth?.startsWith('Bearer ')) return false;
  const expected = Buffer.from(secret);
  const provided = Buffer.from(auth.slice(7));
  return expected.length === provided.length && timingSafeEqual(expected, provided);
}

const responder = (body: unknown, status: number) => NextResponse.json(body, {
  status, headers: { 'Cache-Control': 'no-store' },
});

export async function GET(request: Request) {
  if (!autorizado(request)) return responder({ error: 'NO_AUTORIZADO' }, 401);
  if (process.env.CRM_ANALYTICS_CRON_ENABLED !== 'true') {
    return responder({ error: 'CRON_DESACTIVADO' }, 503);
  }
  // No iniciar otras empresas al superar el presupuesto de admisión.
  // Cada transacción tiene máximo 2s de espera + 30s de ejecución.
  const ahora = new Date();
  const ventana = convertirVentanaAnalytics(ahora);
  if (!ventana) return responder({ estado: 'FUERA_VENTANA', tenantIds: [], resultados: [], admitidos: 0, noAdmitidos: 0 }, 200);
  const deadline = Math.min(ahora.getTime() + 25_000, ventana.fin.getTime());
  let tenantIds: string[], cursores: CursorAnalytics[];
  try {
    const licencias = await prismaPlatform.tenantLicense.findMany({
      where: { activa: true, inicio: { lte: ahora }, expiracion: { gt: ahora } },
      select: { tenantId: true, tenantLicenseId: true, activa: true, inicio: true, expiracion: true,
        features: true, featureOverrides: true, plan: { select: { features: true } } },
    });
    tenantIds = seleccionarTenantsAnalytics(licencias, ahora);
    cursores = tenantIds.length ? await prismaPlatform.analyticsCronCursor.findMany({
      where: { tenantId: { in: tenantIds } },
      select: { tenantId: true, jornada: true, estado: true, intentos: true,
        ultimoIntentoEn: true, proximoIntentoEn: true, leaseVence: true },
    }) : [];
  } catch {
    return responder({ error: 'LICENCIAS_NO_DISPONIBLES' }, 500);
  }
  const { status, ...resumen } = await ejecutarAnalyticsProgramado(tenantIds, cursores, ventana, deadline);
  let alertasPendientes: number | null = null;
  try {
    alertasPendientes = tenantIds.length ? await prismaPlatform.analyticsCronCursor.count({
      where: { tenantId: { in: tenantIds }, alertaPendiente: true },
    }) : 0;
  } catch { console.warn('[crm-analytics-cron-alerta]', JSON.stringify({ jornada: ventana.jornada, estado: 'NO_DISPONIBLE' })); }
  if (alertasPendientes && alertasPendientes > 0) {
    // Señal estructurada para el operador, sin destinatario, ID, texto libre ni envío real.
    console.warn('[crm-analytics-cron-alerta]', JSON.stringify({ jornada: ventana.jornada, alertasPendientes }));
  }
  console.info('[crm-analytics-cron]', JSON.stringify({
    status, jornada: ventana.jornada, tenants: tenantIds.length, alertasPendientes, duracionMs: Date.now() - ahora.getTime(),
    resultados: resumen.resultados.reduce<Record<string, number>>((acc, r) => {
      acc[r.estado] = (acc[r.estado] ?? 0) + 1;
      return acc;
    }, {}),
  }));
  return responder({ jornada: ventana.jornada, tenantIds, ...resumen, alertasPendientes }, status);
}
