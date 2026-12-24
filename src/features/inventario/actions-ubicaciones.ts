'use server';

import { z } from 'zod';
import { revalidatePath } from 'next/cache';

import { prisma } from '@/lib/prisma';
import type { Prisma } from '@/generated/prisma/client';
import { acquireAccountingTenantLock } from '@/features/contabilidad/services/accounting-tenant-lock-service';
import { ActionError, withAction } from '@/lib/server-actions';
import { requireFeature, requireTenant } from '@/lib/services/tenant-scope';
import type { AuthenticatedUser } from '@/lib/auth-middleware';

const ubicacionesHijasSchema = z.object({ almacenId: z.string().min(1) });
const ubicacionSchema = z.object({
  almacenId: z.string().trim().min(1),
  parentId: z.string().trim().min(1).nullable().optional(),
  nombre: z.string().trim().min(1).max(120),
  tipo: z.string().trim().min(1).max(40),
});
const updateUbicacionSchema = z.object({
  id: z.string().trim().min(1),
  parentId: z.string().trim().min(1).nullable().optional(),
  nombre: z.string().trim().min(1).max(120).optional(),
  tipo: z.string().trim().min(1).max(40).optional(),
}).refine((input) => input.parentId !== undefined || input.nombre !== undefined || input.tipo !== undefined);

/**
 * @description Valida que el padre pertenezca al mismo almacén y sea una raíz.
 * @param {string} tenantId - Empresa autenticada.
 * @param {string} almacenId - Almacén de la ubicación.
 * @param {string} parentId - ID del padre solicitado.
 * @returns {Promise<{ id: string; parentId: string | null }>} Padre validado.
 */
async function requireRootParent(tx: Prisma.TransactionClient, tenantId: string, almacenId: string, parentId: string) {
  const parent = await tx.ubicacion.findFirst({
    where: { id: parentId, tenantId, almacenId },
    select: { id: true, parentId: true, _count: { select: { stockDetalles: true, movimientos: true, ajustes: true, conteos: true, reglasPutaway: true } } },
  });
  if (!parent) throw new ActionError('Ubicación padre no encontrada en el almacén', 'NOT_FOUND');
  if (parent.parentId) {
    throw new ActionError('Las ubicaciones admiten un solo nivel hijo', 'UBICACION_NIVEL_MAXIMO');
  }
  if (Object.values(parent._count).some(count => count > 0)) {
    throw new ActionError('No se puede convertir una hoja con inventario o referencias en una ubicación padre.', 'UBICACION_EN_USO');
  }
  return parent;
}

/**
 * @description Lista todas las ubicaciones de un almacén del tenant.
 * @param {{ almacenId: string }} input - Almacén consultado.
 * @param {AuthenticatedUser} user - Usuario autenticado.
 * @returns {Promise<unknown[]>} Ubicaciones ordenadas por nombre.
 */
export const getUbicacionesAction = withAction(
  async (input: { almacenId: string }, user: AuthenticatedUser) => {
    const parsed = ubicacionesHijasSchema.parse(input);
    const tenantId = requireTenant(user);
    requireFeature(user, 'ubicaciones-avanzadas', 'consultar ubicaciones avanzadas');
    const almacen = await prisma.almacen.findFirst({
      where: { tenantId, almacenId: parsed.almacenId },
      select: { almacenId: true },
    });
    if (!almacen) throw new ActionError('Almacén no encontrado', 'NOT_FOUND');
    return prisma.ubicacion.findMany({
      where: { tenantId, almacenId: parsed.almacenId },
      orderBy: [{ parentId: 'asc' }, { nombre: 'asc' }, { id: 'asc' }],
    });
  },
);

/**
 * @description Crea una ubicación raíz o hija de una raíz en el tenant activo.
 * @param {z.infer<typeof ubicacionSchema>} input - Almacén, padre y datos visibles.
 * @param {AuthenticatedUser} user - Usuario autenticado.
 * @returns {Promise<unknown>} Ubicación persistida.
 */
export const createUbicacionAction = withAction(
  async (input: z.infer<typeof ubicacionSchema>, user: AuthenticatedUser) => {
    const parsed = ubicacionSchema.parse(input);
    const tenantId = requireTenant(user);
    requireFeature(user, 'ubicaciones-avanzadas', 'gestionar ubicaciones avanzadas');
    const ubicacion = await prisma.$transaction(async tx => {
      await acquireAccountingTenantLock(tx, tenantId);
      const almacen = await tx.almacen.findFirst({
        where: { tenantId, almacenId: parsed.almacenId },
        select: { almacenId: true },
      });
      if (!almacen) throw new ActionError('Almacén no encontrado', 'NOT_FOUND');
      if (parsed.parentId) await requireRootParent(tx, tenantId, parsed.almacenId, parsed.parentId);

      const ubicacion = await tx.ubicacion.create({
        data: {
          tenantId,
          almacenId: parsed.almacenId,
          parentId: parsed.parentId ?? null,
          nombre: parsed.nombre,
          tipo: parsed.tipo,
        },
      });
      return ubicacion;
    });
    revalidatePath('/busy/inventario');
    return ubicacion;
  },
);

/**
 * @description Actualiza nombre, tipo o padre sin permitir ciclos ni profundidad mayor a uno.
 * @param {z.infer<typeof updateUbicacionSchema>} input - ID y campos mutables.
 * @param {AuthenticatedUser} user - Usuario autenticado.
 * @returns {Promise<unknown>} Ubicación actualizada.
 */
export const updateUbicacionAction = withAction(
  async (input: z.infer<typeof updateUbicacionSchema>, user: AuthenticatedUser) => {
    const parsed = updateUbicacionSchema.parse(input);
    const tenantId = requireTenant(user);
    requireFeature(user, 'ubicaciones-avanzadas', 'gestionar ubicaciones avanzadas');
    const ubicacion = await prisma.$transaction(async tx => {
      await acquireAccountingTenantLock(tx, tenantId);
      const current = await tx.ubicacion.findFirst({
        where: { id: parsed.id, tenantId },
        select: { id: true, almacenId: true, parentId: true, _count: { select: { children: true } } },
      });
      if (!current) throw new ActionError('Ubicación no encontrada', 'NOT_FOUND');

      if (parsed.parentId !== undefined && parsed.parentId !== current.parentId) {
        if (parsed.parentId === parsed.id) {
          throw new ActionError('Una ubicación no puede ser su propio padre', 'UBICACION_NIVEL_MAXIMO');
        }
        if (parsed.parentId) await requireRootParent(tx, tenantId, current.almacenId, parsed.parentId);
        if (parsed.parentId && current._count.children > 0) {
          throw new ActionError('Una ubicación con hijos no puede convertirse en hoja', 'UBICACION_NIVEL_MAXIMO');
        }
      }

      const data = {
        ...(parsed.nombre !== undefined ? { nombre: parsed.nombre } : {}),
        ...(parsed.tipo !== undefined ? { tipo: parsed.tipo } : {}),
        ...(parsed.parentId !== undefined ? { parentId: parsed.parentId } : {}),
      };
      const ubicacion = await tx.ubicacion.update({ where: { id: current.id }, data });
      return ubicacion;
    });
    revalidatePath('/busy/inventario');
    return ubicacion;
  },
);

/**
 * @description Elimina una ubicación sin hijos, stock ni referencias históricas.
 * @param {string} id - Identificador de la ubicación.
 * @param {AuthenticatedUser} user - Usuario autenticado.
 * @returns {Promise<{ id: string; eliminado: true }>} Confirmación de borrado.
 */
export const deleteUbicacionAction = withAction(
  async (id: string, user: AuthenticatedUser) => {
    if (!id?.trim()) throw new ActionError('La ubicación es obligatoria', 'VALIDATION_ERROR');
    const tenantId = requireTenant(user);
    requireFeature(user, 'ubicaciones-avanzadas', 'gestionar ubicaciones avanzadas');
    const current = await prisma.ubicacion.findFirst({
      where: { id, tenantId },
      select: {
        id: true,
        _count: { select: {
          children: true,
          stockDetalles: true,
          movimientos: true,
          ajustes: true,
          conteos: true,
          reglasPutaway: true,
        } },
      },
    });
    if (!current) throw new ActionError('Ubicación no encontrada', 'NOT_FOUND');
    const referencias = Object.values(current._count).reduce((total, count) => total + count, 0);
    if (referencias > 0) {
      throw new ActionError('No se puede eliminar una ubicación con hijos o referencias', 'UBICACION_EN_USO');
    }
    try {
      await prisma.ubicacion.delete({ where: { id: current.id } });
    } catch (error) {
      if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'P2003') {
        throw new ActionError('No se puede eliminar una ubicación con referencias', 'UBICACION_EN_USO');
      }
      throw error;
    }
    revalidatePath('/busy/inventario');
    return { id: current.id, eliminado: true as const };
  },
);

/**
 * @description Lista las hojas jerárquicas de un almacén del tenant.
 * @param {{ almacenId: string }} input - Almacén cuyas hojas se consultan.
 * @param {AuthenticatedUser} user - Usuario autenticado.
 * @returns {Promise<Array<{ id: string; nombre: string; parentId: string | null }>>}
 * Hojas ordenadas por nombre.
 */
export const getUbicacionesHijasAction = withAction(
  async (input: { almacenId: string }, user: AuthenticatedUser) => {
    const parsed = ubicacionesHijasSchema.parse(input);
    const tenantId = requireTenant(user);
    requireFeature(user, 'ubicaciones-avanzadas', 'consultar ubicaciones avanzadas');

    const almacen = await prisma.almacen.findFirst({
      where: { tenantId, almacenId: parsed.almacenId },
      select: { almacenId: true },
    });
    if (!almacen) throw new ActionError('Almacén no encontrado', 'NOT_FOUND');

    return prisma.ubicacion.findMany({
      where: {
        tenantId,
        almacenId: parsed.almacenId,
        children: { none: {} },
      },
      select: { id: true, nombre: true, parentId: true },
      orderBy: [{ nombre: 'asc' }, { id: 'asc' }],
    });
  },
);
