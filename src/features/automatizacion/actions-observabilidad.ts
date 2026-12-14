'use server';

import { withAction, ActionError } from '@/lib/server-actions';
import { prisma } from '@/lib/prisma';
import { hasFeature, requireFeature, requirePermission, requireTenant } from '@/lib/services/tenant-scope';
import type { AuthenticatedUser } from '@/lib/auth-middleware';
import { simularEventoRetenido } from './services/outbox-simulacion';

/** @description Últimas ejecuciones registradas, sin payload o errores sensibles. */
export const getEjecucionesTriggerAction = withAction(async (_input: void, user: AuthenticatedUser) => {
  requireFeature(user, 'automatizacion-triggers', 'consultar ejecuciones');
  requirePermission(user, 'operaciones.clientes.gestionar', 'consultar ejecuciones');
  const tenantId = requireTenant(user);
  const filas = await prisma.triggerEjecucion.findMany({
    where: { tenantId, trigger: { tenantId }, cliente: { tenantId } },
    orderBy: [{ enviadoEn: { sort: 'desc', nulls: 'last' } }, { ejecucionId: 'desc' }],
    take: 20,
    select: { ejecucionId: true, triggerId: true, clienteId: true, estado: true, enviadoEn: true },
  });
  return filas.map(({ ejecucionId, triggerId, clienteId, estado, enviadoEn }) => ({
    ejecucionId, triggerId, clienteId,
    estado: ['PENDIENTE', 'ENVIADO', 'FALLIDO', 'SIMULADO', 'OMITIDO'].includes(estado)
      ? estado : 'DESCONOCIDO',
    enviadoEn: estado === 'ENVIADO' ? enviadoEn?.toISOString() ?? null : null,
    error: estado === 'FALLIDO' ? 'La ejecución falló' : null,
  }));
});

/** @description Contadores separados de eventos internos y entregas; retención solo revisión. */
export const getEstadoAutomatizacionAction = withAction(async (_input: void, user: AuthenticatedUser) => {
  if (!hasFeature(user, 'automatizacion-webhooks')) {
    requireFeature(user, 'automatizacion-triggers', 'consultar automatización');
  }
  requirePermission(user, 'operaciones.clientes.gestionar', 'consultar automatización');
  const tenantId = requireTenant(user);
  const grupos = await prisma.eventoLealtadOutbox.groupBy({
    by: ['estado'], where: { tenantId }, _count: { _all: true },
  });
  let entregas: { pendientes: number; enProceso: number; reintentos: number; enviados: number;
    fallosTerminales: number; enviadosParaRevision: number; fallosParaRevision: number } | null = null;
  if (hasFeature(user, 'automatizacion-webhooks')) {
    const ahora = Date.now();
    const [estados, enviadosParaRevision, fallosParaRevision] = await Promise.all([
      prisma.entregaWebhookCrm.groupBy({ by: ['estado'], where: { tenantId }, _count: { _all: true } }),
      prisma.entregaWebhookCrm.count({ where: { tenantId, estado: 'ENVIADO', enviadoEn: { lte: new Date(ahora - 30 * 86400000) } } }),
      prisma.entregaWebhookCrm.count({ where: { tenantId, estado: 'FALLO_TERMINAL', terminalEn: { lte: new Date(ahora - 90 * 86400000) } } }),
    ]);
    const count = (estado: string) => estados.find(g => g.estado === estado)?._count._all ?? 0;
    entregas = { pendientes: count('PENDIENTE'), enProceso: count('EN_PROCESO'), reintentos: count('REINTENTO'),
      enviados: count('ENVIADO'), fallosTerminales: count('FALLO_TERMINAL'), enviadosParaRevision, fallosParaRevision };
  }
  return {
    entregas,
    retenidos: grupos.find((g) => g.estado === 'RETENIDO')?._count._all ?? 0,
    simulados: grupos.find((g) => g.estado === 'SIMULADO')?._count._all ?? 0,
    entregaHabilitada: false as const,
  };
});

/** @description Prueba manual opcional, deshabilitada por defecto, nunca hace entrega. */
export const simularEventoRetenidoAction = withAction(async (id: string, user: AuthenticatedUser) => {
  requireFeature(user, 'automatizacion-webhooks', 'simular webhook');
  requirePermission(user, 'operaciones.clientes.gestionar', 'simular webhook');
  const tenantId = requireTenant(user);
  if (process.env.CRM_LOYALTY_SIMULATION_ENABLED !== 'true') {
    throw new ActionError('Simulación deshabilitada', 'FEATURE_DISABLED');
  }
  if (typeof id !== 'string' || !/^crm-v1-[a-f0-9]{64}$/.test(id)) {
    throw new ActionError('Identificador de evento no válido', 'VALIDATION_ERROR');
  }
  const nuevo = await prisma.$transaction((tx) => simularEventoRetenido(tx, {
    tenantId, id, ahora: new Date(),
  }));
  return { nuevo, estado: 'SIMULADO' as const };
});
