import { prisma } from '@/lib/prisma';
import { ActionError } from '@/lib/server-actions';
import { acquireAccountingTenantLock } from '@/features/contabilidad/services/accounting-tenant-lock-service';
import type { SerieInput, SerieUpdateInput } from '../schemas';

/** Serialize ordinary configuration replacements per tenant; clear and write together. */
export async function createSeriesForTenant(tenantId: string, input: SerieInput) {
  return prisma.$transaction(async tx => {
    await acquireAccountingTenantLock(tx, tenantId);
    const existing = await tx.serieFacturacion.findFirst({ where: { tenantId, prefijo: input.prefijo } });
    if (existing) throw new ActionError(`Ya existe una serie con el prefijo '${input.prefijo}'`, 'DUPLICATE');
    if (input.esPorDefecto) {
      await tx.serieFacturacion.updateMany({ where: { tenantId, esPorDefecto: true }, data: { esPorDefecto: false } });
    }
    return tx.serieFacturacion.create({
      data: { tenantId, prefijo: input.prefijo, descripcion: input.descripcion, activa: input.activa ?? true, esPorDefecto: input.esPorDefecto ?? false },
    });
  });
}

export async function updateSeriesForTenant(tenantId: string, input: SerieUpdateInput) {
  const { serieId, ...data } = input;
  return prisma.$transaction(async tx => {
    await acquireAccountingTenantLock(tx, tenantId);
    const existing = await tx.serieFacturacion.findFirst({ where: { tenantId, serieId } });
    if (!existing) throw new ActionError('Serie no encontrada', 'NOT_FOUND');
    if (data.prefijo && data.prefijo !== existing.prefijo) {
      const duplicate = await tx.serieFacturacion.findFirst({ where: { tenantId, prefijo: data.prefijo } });
      if (duplicate) throw new ActionError(`Ya existe una serie con el prefijo '${data.prefijo}'`, 'DUPLICATE');
    }
    if (data.esPorDefecto) {
      await tx.serieFacturacion.updateMany({ where: { tenantId, esPorDefecto: true, serieId: { not: serieId } }, data: { esPorDefecto: false } });
    }
    return tx.serieFacturacion.update({ where: { tenantId, serieId }, data });
  });
}
