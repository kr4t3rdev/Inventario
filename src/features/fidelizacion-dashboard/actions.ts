/**
 * @description Server Actions para el dashboard de KPIs de fidelización.
 *
 * Proporciona consultas de métricas clave: CLV, AOV, churn rate,
 * redemption rate, breakage, repeat purchase rate.
 *
 * @module features/fidelizacion-dashboard/actions
 */
'use server';

import { withAction, ActionError } from '@/lib/server-actions';
import { prisma } from '@/lib/prisma';
import { leerKPIsFidelizacion } from '@/features/fidelizacion-dashboard/services/kpis-fidelizacion';
import { leerDistribucionRFM } from '@/features/cliente-analytics/services/rfm-read';
import { requireFeature, requireTenant } from '@/lib/services/tenant-scope';
import type { AuthenticatedUser } from '@/lib/auth-middleware';

/**
 * @description Obtiene los KPIs principales de fidelización.
 * @param {void} _input - Sin parámetros.
 * @param {AuthenticatedUser} user - Usuario autenticado.
 * @returns {Promise<object>} KPIs de fidelización.
 */
export const getFidelizacionKPIsAction = withAction(
  async (_input: void, user: AuthenticatedUser) => {
    requireFeature(user, 'fidelizacion-dashboard', 'consultar KPIs de fidelización');
    return leerKPIsFidelizacion(requireTenant(user));
  },
);

/**
 * @description Obtiene la distribución de clientes por segmento RFM.
 * @param {void} _input - Sin parámetros.
 * @param {AuthenticatedUser} user - Usuario autenticado.
 * @returns {Promise<object[]>} Distribución por segmento.
 */
export const getRFMDistribucionAction = withAction(
  async (_input: void, user: AuthenticatedUser) => {
    requireFeature(user, 'fidelizacion-dashboard', 'consultar distribución RFM');
    const tenantId = requireTenant(user);
    return leerDistribucionRFM(tenantId);
  },
);

/**
 * @description Obtiene la distribución de clientes por tier de lealtad.
 * @param {void} _input - Sin parámetros.
 * @param {AuthenticatedUser} user - Usuario autenticado.
 * @returns {Promise<object[]>} Distribución por tier.
 */
export const getTierDistribucionAction = withAction(
  async (_input: void, user: AuthenticatedUser) => {
    requireFeature(user, 'fidelizacion-dashboard', 'consultar distribución de tiers');
    const tenantId = requireTenant(user);
    const niveles = await prisma.clienteLealtad.groupBy({
      by: ['tierActual'],
      where: { tenantId, cliente: { tenantId }, programa: { tenantId }, tierActual: { not: null } },
      _count: { tierActual: true },
      orderBy: [{ _count: { tierActual: 'desc' } }, { tierActual: 'asc' }],
    });
    return niveles.flatMap(({ tierActual, _count }) =>
      tierActual === null ? [] : [{ tier: tierActual, count: _count.tierActual }]);
  },
);

/**
 * @description Obtiene la tendencia de churn de los últimos 6 meses.
 * @param {void} _input - Sin parámetros.
 * @param {AuthenticatedUser} user - Usuario autenticado.
 * @returns {Promise<object[]>} Tendencia de churn.
 */
export const getChurnTrendAction = withAction(
  async (_input: void, user: AuthenticatedUser) => {
    requireFeature(user, 'fidelizacion-dashboard', 'consultar tendencia de churn');
    requireTenant(user);
    // updatedAt no es un snapshot histórico: nunca presentarlo como tendencia.
    throw new ActionError('No existe una serie histórica de churn verificable', 'FEATURE_DISABLED');
  },
);

/**
 * @description Obtiene la distribución de CLV de los clientes.
 * @param {void} _input - Sin parámetros.
 * @param {AuthenticatedUser} user - Usuario autenticado.
 * @returns {Promise<object>} Estadísticas de CLV.
 */
export const getCLVDistribucionAction = withAction(
  async (_input: void, user: AuthenticatedUser) => {
    requireFeature(user, 'fidelizacion-dashboard', 'consultar distribución de CLV');
    const tenantId = requireTenant(user);
    const stats = await prisma.clienteAnalytics.aggregate({
      where: { tenantId, clv: { not: null } },
      _avg: { clv: true },
      _min: { clv: true },
      _max: { clv: true },
      _count: { clv: true },
    });
    return {
      promedio: stats._avg.clv ?? null,
      minimo: stats._min.clv ?? null,
      maximo: stats._max.clv ?? null,
      totalClientes: stats._count.clv ?? 0,
    };
  },
);

/**
 * @description Obtiene la tasa de redención de puntos por mes.
 * @param {void} _input - Sin parámetros.
 * @param {AuthenticatedUser} user - Usuario autenticado.
 * @returns {Promise<object[]>} Tasa de redención mensual.
 */
export const getRedemptionTrendAction = withAction(
  async (_input: void, user: AuthenticatedUser) => {
    requireFeature(user, 'fidelizacion-dashboard', 'consultar tasa de redención');
    const tenantId = requireTenant(user);
    const ahora = new Date();
    const desde = new Date(Date.UTC(ahora.getUTCFullYear(), ahora.getUTCMonth() - 5, 1));
    return prisma.$queryRaw<Array<{ mes: string; canjeados: number; ganados: number }>>`
      SELECT
        TO_CHAR(h."createdAt", 'YYYY-MM') AS mes,
        COALESCE(SUM(-h.puntos::bigint) FILTER (WHERE h.tipo = 'CANJE' AND h.puntos < 0), 0)::float8 AS canjeados,
        COALESCE(SUM(h.puntos) FILTER (WHERE h.puntos > 0
          AND h.tipo IN ('COMPRA', 'CASHBACK', 'BONUS', 'CUMPLEANOS', 'REFERIDO', 'MISION', 'MANUAL')), 0)::float8 AS ganados
      FROM "HistorialPuntos" h
      JOIN "ProgramaLealtad" p ON p."programaId" = h."programaId" AND p."tenantId" = h."tenantId"
      JOIN "Cliente" c ON c."clienteId" = h."clienteId" AND c."tenantId" = h."tenantId"
      WHERE h."tenantId" = ${tenantId}
        AND h."createdAt" >= ${desde} AND h."createdAt" <= ${ahora}
      GROUP BY 1
      ORDER BY mes DESC
    `;
  },
);
