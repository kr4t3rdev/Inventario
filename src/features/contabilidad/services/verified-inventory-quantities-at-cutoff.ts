import type { Prisma } from '@/generated/prisma/client';
import { prisma } from '@/lib/prisma';

import { readInventoryQuantitiesAtCutoff } from './inventory-quantities-at-cutoff';
import { assertInventoryWriteCoverage } from './inventory-write-coverage';

/** Falta una captura de inventario que cubra el corte solicitado. */
export class InventoryCutoffEvidenceError extends Error {}

/**
 * @description Reconstruye existencias desde la captura inicial persistida y el kardex.
 * @param scope - Tenant y fecha de corte exclusiva.
 * @param db - Cliente que abre la instantánea de lectura.
 * @returns Cantidades por ubicación padre respaldadas por la auditoría de escrituras.
 */
export async function readVerifiedInventoryQuantitiesAtCutoff(
  scope: { tenantId: string; cutoff: Date },
  db: Pick<typeof prisma, '$transaction'> = prisma,
) {
  return db.$transaction(
    (tx) => readVerifiedInventoryQuantitiesAtCutoffInTransaction(tx, scope),
    { isolationLevel: 'RepeatableRead' },
  );
}

/**
 * @description Verifica existencias usando el snapshot transaccional del cierre que la invoca.
 * @param tx - Cliente transaccional que conserva el snapshot contable del cierre.
 * @param scope - Tenant y fecha de corte exclusiva.
 * @returns Cantidades por ubicación padre respaldadas por auditoría.
 */
export async function readVerifiedInventoryQuantitiesAtCutoffInTransaction(
  tx: Prisma.TransactionClient,
  scope: { tenantId: string; cutoff: Date },
) {
    const [snapshot] = await tx.$queryRaw<Array<{ at: Date }>>`
      SELECT statement_timestamp() AS "at"
    `;
    const anchor = await tx.capturaInicialAuditoriaInventario.findUnique({
      where: { id: 'stock-ubicacion' },
    });
    const { tenantId, cutoff } = scope;
    if (!anchor || !snapshot || !Number.isFinite(cutoff.getTime()) ||
      cutoff < anchor.registradaAt || cutoff > snapshot.at) {
      throw new InventoryCutoffEvidenceError(
        'Inventario sin captura inicial verificable para la fecha de corte',
      );
    }

    const opening = await tx.auditoriaEscrituraInventario.findMany({
      where: {
        tenantId, operacion: 'ANCLA', registradaAt: anchor.registradaAt,
        transaccion: anchor.transaccion, secuencia: { lte: anchor.hastaSecuencia },
      },
      select: {
        productoId: true, tipoUbicacion: true, ubicacionId: true, cantidadDespues: true,
      },
    });
    // El límite de auditoría se amplía 1 ms para cubrir la precisión TIMESTAMPTZ(3)
    // cuando statement_timestamp() contiene microsegundos que JS trunca al leerlo.
    const boundaries = {
      tenantId, from: anchor.registradaAt, until: new Date(snapshot.at.getTime() + 1),
    };
    await assertInventoryWriteCoverage(tx, { ...boundaries, afterSequence: anchor.hastaSecuencia });
    return readInventoryQuantitiesAtCutoff(tx, {
      ...boundaries, cutoff,
      opening: opening.map(({ cantidadDespues, ...location }) => ({
        ...location, cantidad: cantidadDespues ?? -1,
      })),
    });
}
