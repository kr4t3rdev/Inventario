/**
 * @description Server Actions para automatización (triggers y webhooks).
 *
 * @module features/automatizacion/actions
 */
'use server';

import { revalidatePath } from 'next/cache';
import { withAction, ActionError } from '@/lib/server-actions';
import { prisma } from '@/lib/prisma';
import { requireFeature, requirePermission, requireTenant } from '@/lib/services/tenant-scope';
import type { AuthenticatedUser } from '@/lib/auth-middleware';
import type { Prisma } from '@/generated/prisma/client';
import { triggerAutomatizacionSchema, triggerAutomatizacionUpdateSchema } from './schemas';
import type { TriggerAutomatizacionInput, TriggerAutomatizacionUpdateInput, WebhookLealtadInput } from './schemas';

/**
 * @description Crea un nuevo trigger de automatización.
 * @param {TriggerAutomatizacionInput} input - Datos del trigger.
 * @param {AuthenticatedUser} user - Usuario autenticado.
 * @returns {Promise<object>} Trigger creado.
 */
export const createTriggerAction = withAction(
  async (input: TriggerAutomatizacionInput, user: AuthenticatedUser) => {
    requireFeature(user, 'automatizacion-triggers', 'crear trigger');
    requirePermission(user, 'operaciones.clientes.gestionar', 'crear trigger');
    const parsed = triggerAutomatizacionSchema.strict().parse(input);
    const tenantId = requireTenant(user);

    const trigger = await prisma.triggerAutomatizacion.create({
      data: {
        tenantId,
        nombre: parsed.nombre,
        evento: parsed.evento,
        condiciones: parsed.condiciones as Prisma.InputJsonObject,
        accion: parsed.accion,
        payload: parsed.payload as Prisma.InputJsonObject,
        canal: parsed.canal,
        delayMinutos: parsed.delayMinutos,
        activo: parsed.activo,
        vecesMaximo: parsed.vecesMaximo ?? null,
      },
    });

    revalidatePath('/busy/automatizacion');
    return trigger;
  },
);

/**
 * @description Actualiza un trigger existente.
 * @param {object} input - ID y campos a actualizar.
 * @param {AuthenticatedUser} user - Usuario autenticado.
 * @returns {Promise<object>} Trigger actualizado.
 */
export const updateTriggerAction = withAction(
  async (input: TriggerAutomatizacionUpdateInput, user: AuthenticatedUser) => {
    requireFeature(user, 'automatizacion-triggers', 'editar trigger');
    requirePermission(user, 'operaciones.clientes.gestionar', 'editar trigger');
    const tenantId = requireTenant(user);

    const { triggerId, condiciones, payload, ...data } = triggerAutomatizacionUpdateSchema.strict().parse(input);
    const existente = await prisma.triggerAutomatizacion.findFirst({
      where: { triggerId, tenantId },
    });
    if (!existente) throw new ActionError('Trigger no encontrado', 'NOT_FOUND');

    const trigger = await prisma.triggerAutomatizacion.update({
      where: { triggerId, tenantId },
      data: {
        ...data,
        ...(condiciones === undefined ? {} : { condiciones: condiciones as Prisma.InputJsonObject }),
        ...(payload === undefined ? {} : { payload: payload as Prisma.InputJsonObject }),
      },
    });

    revalidatePath('/busy/automatizacion');
    return trigger;
  },
);

/**
 * @description Obtiene todos los triggers de un tenant.
 * @param {void} _input - Sin parámetros.
 * @param {AuthenticatedUser} user - Usuario autenticado.
 * @returns {Promise<object[]>} Lista de triggers.
 */
export const getTriggersAction = withAction(
  async (_input: void, user: AuthenticatedUser) => {
    requireFeature(user, 'automatizacion-triggers', 'consultar triggers');
    requirePermission(user, 'operaciones.clientes.gestionar', 'consultar triggers');
    const tenantId = requireTenant(user);
    return prisma.triggerAutomatizacion.findMany({
      where: { tenantId },
      orderBy: [{ createdAt: 'desc' }, { triggerId: 'asc' }],
      select: { triggerId: true, nombre: true, evento: true, accion: true,
        canal: true, activo: true, vecesMaximo: true },
    });
  },
);

/** @description La creación de destinos reales queda bloqueada hasta D4. */
export const createWebhookAction = withAction(
  async (_input: WebhookLealtadInput, user: AuthenticatedUser) => {
    requireFeature(user, 'automatizacion-webhooks', 'crear webhook');
    requirePermission(user, 'operaciones.clientes.gestionar', 'crear webhook');
    requireTenant(user);
    throw new ActionError('Configuración de destinos reales deshabilitada', 'FEATURE_DISABLED');
  },
);

/** @description Muestra únicamente el origen, sin credenciales, ruta ni parámetros. */
function origenVisible(url: string): string | null {
  try {
    const parsed = new URL(url);
    return ['https:', 'http:'].includes(parsed.protocol) ? parsed.origin : null;
  } catch { return null; }
}

/** @description Consulta metadatos del tenant, nunca el secreto ni errores crudos. */
export const getWebhooksAction = withAction(
  async (_input: void, user: AuthenticatedUser) => {
    requireFeature(user, 'automatizacion-webhooks', 'consultar webhooks');
    requirePermission(user, 'operaciones.clientes.gestionar', 'consultar webhooks');
    const tenantId = requireTenant(user);
    const filas = await prisma.webhookLealtad.findMany({
      where: { tenantId },
      orderBy: { createdAt: 'desc' },
      select: { webhookId: true, tenantId: true, url: true, eventos: true,
        activo: true, createdAt: true, updatedAt: true },
    });
    return filas.map(({ webhookId, tenantId, url, eventos, activo, createdAt, updatedAt }) => ({
      webhookId, tenantId, url: origenVisible(url), eventos, activo, createdAt, updatedAt,
      entregaHabilitada: false as const,
    }));
  },
);

/**
 * @description Desactiva un trigger.
 * @param {string} triggerId - ID del trigger.
 * @param {AuthenticatedUser} user - Usuario autenticado.
 * @returns {Promise<object>} Trigger desactivado.
 */
export const disableTriggerAction = withAction(
  async (triggerId: string, user: AuthenticatedUser) => {
    requireFeature(user, 'automatizacion-triggers', 'desactivar trigger');
    requirePermission(user, 'operaciones.clientes.gestionar', 'desactivar trigger');
    const tenantId = requireTenant(user);

    const existente = await prisma.triggerAutomatizacion.findFirst({
      where: { triggerId, tenantId },
    });
    if (!existente) throw new ActionError('Trigger no encontrado', 'NOT_FOUND');

    const trigger = await prisma.triggerAutomatizacion.update({
      where: { triggerId, tenantId },
      data: { activo: false },
    });

    revalidatePath('/busy/automatizacion');
    return trigger;
  },
);
