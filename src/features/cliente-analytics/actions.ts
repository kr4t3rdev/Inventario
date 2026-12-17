/**
 * @description Server Actions para consultas de analytics de clientes.
 *
 * Proporciona acceso a datos de RFM, CLV, churn, basket analysis
 * y cohortes. Todas las queries usan withAction para auth.
 *
 * @module features/cliente-analytics/actions
 */
'use server';

import { withAction, ActionError } from '@/lib/server-actions';
import { prisma } from '@/lib/prisma';
import { leerDistribucionRFM } from '@/features/cliente-analytics/services/rfm-read';
import { requireFeature, requirePermission, requireTenant } from '@/lib/services/tenant-scope';
import type { AuthenticatedUser } from '@/lib/auth-middleware';
import { ejecutarJobAnalyticsManual } from './jobs/analytics-manual-job';

/**
 * @description Obtiene los analytics de un cliente específico.
 * @param {string} clienteId - ID del cliente.
 * @param {AuthenticatedUser} user - Usuario autenticado.
 * @returns {Promise<object | null>} Datos analytics del cliente.
 */
export const getClienteAnalyticsAction = withAction(
  async (clienteId: string, user: AuthenticatedUser) => {
    requireFeature(user, 'cliente-analytics', 'consultar analytics de cliente');
    const tenantId = requireTenant(user);
    if (typeof clienteId !== 'string' || !clienteId.trim()) {
      throw new ActionError('Indica un cliente válido', 'VALIDATION_ERROR');
    }
    return prisma.clienteAnalytics.findFirst({
      where: { tenantId, clienteId: clienteId.trim(), cliente: { tenantId } },
    });
  },
);

/**
 * @description Obtiene la distribución de clientes por segmento RFM.
 * @param {void} _input - Sin parámetros.
 * @param {AuthenticatedUser} user - Usuario autenticado.
 * @returns {Promise<object>} Distribución por segmento.
 */
export const getSegmentoDistribucionAction = withAction(
  async (_input: void, user: AuthenticatedUser) => {
    requireFeature(user, 'cliente-analytics', 'consultar distribución RFM');
    const tenantId = requireTenant(user);
    return leerDistribucionRFM(tenantId);
  },
);

/**
 * @description Obtiene los top N clientes por CLV.
 * @param {object} input - Parámetros de consulta.
 * @param {number} [input.topN=10] - Cantidad de clientes.
 * @param {AuthenticatedUser} user - Usuario autenticado.
 * @returns {Promise<object[]>} Top clientes con CLV.
 */
export const getTopClientesCLVAction = withAction(
  async (input: { topN?: number } = {}, user: AuthenticatedUser) => {
    requireFeature(user, 'cliente-analytics', 'consultar top clientes CLV');
    const tenantId = requireTenant(user);
    const topN = input?.topN ?? 10;
    if (!Number.isInteger(topN) || topN < 1 || topN > 100) {
      throw new ActionError('Cantidad de clientes inválida', 'VALIDATION_ERROR');
    }
    return prisma.clienteAnalytics.findMany({
      where: { tenantId, cliente: { tenantId }, clv: { not: null } },
      orderBy: [{ clv: 'desc' }, { clienteId: 'asc' }],
      take: topN,
      select: { clienteId: true, clv: true, cliente: { select: { nombre: true } } },
    });
  },
);

/**
 * @description Obtiene los clientes en riesgo de churn.
 * @param {object} input - Filtros.
 * @param {string} [input.riesgo] - Nivel de riesgo mínimo.
 * @param {AuthenticatedUser} user - Usuario autenticado.
 * @returns {Promise<object[]>} Clientes en riesgo.
 */
export const getClientesChurnRiskAction = withAction(
  async (input: { riesgo?: string } = {}, user: AuthenticatedUser) => {
    requireFeature(user, 'cliente-churn', 'consultar clientes en riesgo de churn');
    const tenantId = requireTenant(user);
    const riesgo = input?.riesgo ?? 'medio';
    if (!['medio', 'alto', 'critico'].includes(riesgo)) {
      throw new ActionError('Nivel de riesgo inválido', 'VALIDATION_ERROR');
    }
    return prisma.clienteAnalytics.findMany({
      where: { tenantId, cliente: { tenantId },
        probabilidadChurn: { gte: riesgo === 'critico' ? 0.8 : riesgo === 'alto' ? 0.5 : 0.25, lte: 1 },
      },
      orderBy: [{ probabilidadChurn: 'desc' }, { clienteId: 'asc' }],
      take: 100,
      select: { clienteId: true, probabilidadChurn: true, cliente: { select: { nombre: true } } },
    });
  },
);

/**
 * @description Obtiene los pares de productos más frecuentes (basket analysis).
 * @param {object} input - Filtros.
 * @param {number} [input.topN=20] - Cantidad de pares.
 * @param {AuthenticatedUser} user - Usuario autenticado.
 * @returns {Promise<object[]>} Pares de productos.
 */
export const getBasketAnalysisAction = withAction(
  async (input: { topN?: number } = {}, user: AuthenticatedUser) => {
    requireFeature(user, 'cliente-basket', 'consultar basket analysis');
    const tenantId = requireTenant(user);
    const topN = input?.topN ?? 20;
    if (!Number.isInteger(topN) || topN < 1 || topN > 100) {
      throw new ActionError('Cantidad de pares inválida', 'VALIDATION_ERROR');
    }
    return prisma.basketAnalysis.findMany({
      where: { tenantId },
      orderBy: { levantamiento: 'desc' },
      take: topN,
    });
  },
);

/**
 * @description Obtiene las cohortes de clientes.
 * @param {void} _input - Sin parámetros.
 * @param {AuthenticatedUser} user - Usuario autenticado.
 * @returns {Promise<object[]>} Datos de cohortes.
 */
export const getCohortesAction = withAction(
  async (_input: void, user: AuthenticatedUser) => {
    requireFeature(user, 'cliente-analytics', 'consultar cohortes');
    const tenantId = requireTenant(user);
    const cohortes = await prisma.cohorteAnalytics.findMany({
      where: { tenantId },
      orderBy: { periodo: 'desc' },
    });
    return cohortes.map(cohorte => ({
      ...cohorte, canalAdquisicion: cohorte.canalAdquisicion === 'TODOS' ? null : cohorte.canalAdquisicion,
    }));
  },
);

/**
 * @description Ejecuta manualmente el job nocturno de analytics.
 * @param {void} _input - Sin parámetros.
 * @param {AuthenticatedUser} user - Usuario autenticado.
 * @returns {Promise<object>} Resumen del job ejecutado.
 */
export const ejecutarJobAnalyticsAction = withAction(
  async (_input: void, user: AuthenticatedUser) => {
    requireFeature(user, 'cliente-analytics', 'ejecutar job de analytics');
    requirePermission(user, 'operaciones.analitica.ejecutar', 'recalcular la analítica');
    const tenantId = requireTenant(user);
    return ejecutarJobAnalyticsManual(tenantId, user.userId);
  },
);

/**
 * @description Obtiene KPIs generales de fidelización.
 * @param {void} _input - Sin parámetros.
 * @param {AuthenticatedUser} user - Usuario autenticado.
 * @returns {Promise<object>} KPIs de fidelización.
 */
export const getFidelizacionKPIsAction = withAction(
  async (_input: void, user: AuthenticatedUser) => {
    requireFeature(user, 'fidelizacion-dashboard', 'consultar KPIs de fidelización');
    const tenantId = requireTenant(user);

    // Repeat Purchase Rate
    const clientesConMultiplesCompras = await prisma.clienteAnalytics.count({
      where: { tenantId, totalCompras: { gte: 2 } },
    });
    const totalClientes = await prisma.clienteAnalytics.count({
      where: { tenantId, totalCompras: { gte: 1 } },
    });
    const repeatPurchaseRate = totalClientes > 0 ? clientesConMultiplesCompras / totalClientes : 0;

    // Churn Rate
    const clientesInactivos = await prisma.clienteAnalytics.count({
      where: { tenantId, diasDesdeUltima: { gte: 90 } },
    });
    const clientesConAnalytics = await prisma.clienteAnalytics.count({
      where: { tenantId, totalCompras: { gte: 1 } },
    });
    const churnRate = clientesConAnalytics > 0 ? clientesInactivos / clientesConAnalytics : 0;

    // Redemption Rate
    const puntosGanados = await prisma.clienteLealtad.aggregate({
      where: { tenantId },
      _sum: { puntosGanados: true },
    });
    const puntosCanjeados = await prisma.clienteLealtad.aggregate({
      where: { tenantId },
      _sum: { puntosCanjeados: true },
    });
    const redemptionRate = (puntosGanados._sum.puntosGanados || 0) > 0
      ? (puntosCanjeados._sum.puntosCanjeados || 0) / (puntosGanados._sum.puntosGanados || 0)
      : 0;

    // Breakage
    const breakage = (puntosGanados._sum.puntosGanados || 0) - (puntosCanjeados._sum.puntosCanjeados || 0);

    // CLV promedio
    const clvAvg = await prisma.clienteAnalytics.aggregate({
      where: { tenantId, clv: { not: null } },
      _avg: { clv: true },
    });

    return {
      repeatPurchaseRate: Math.round(repeatPurchaseRate * 10000) / 10000,
      churnRate: Math.round(churnRate * 10000) / 10000,
      redemptionRate: Math.round(redemptionRate * 10000) / 10000,
      breakage,
      clvPromedio: clvAvg._avg.clv ?? null,
      totalClientes,
      clientesConLealtad: await prisma.clienteLealtad.count({ where: { tenantId } }),
    };
  },
);
