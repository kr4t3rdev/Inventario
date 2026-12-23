import type { Prisma } from '@/generated/prisma/client';
import {
  diffPlanFeatures, mergePlanFeatures, normalizarPlanFeatures,
  type PlanCatalog, type PlanSyncAction, type StoredFeatures,
} from './catalog-sync';

export type CatalogRow = { planId: string; nombre: string; features: Prisma.JsonValue };
export type CatalogPort = {
  list: () => Promise<CatalogRow[]>;
  replace: (row: CatalogRow, features: StoredFeatures) => Promise<boolean>;
};

export function applyRequested(args: string[]): boolean {
  if (!args.length || (args.length === 1 && args[0] === '--dry-run')) return false;
  if (args.length === 1 && args[0] === '--apply') return true;
  throw new Error('Usa exclusivamente --dry-run o --apply.');
}

/** Calcula todos los cambios antes de escribir; el adaptador debe comparar la versión leída. */
export async function runCatalogSync(
  port: CatalogPort, catalog: PlanCatalog, apply = false,
): Promise<{ actions: PlanSyncAction[]; applied: number }> {
  const pending = (await port.list()).flatMap(row => {
    if (!Object.prototype.hasOwnProperty.call(catalog, row.nombre)) return [];
    const original = normalizarPlanFeatures(row.features);
    const canonical = catalog[row.nombre];
    const changes = diffPlanFeatures(original, canonical);
    return changes.length ? [{
      row, merged: mergePlanFeatures(original, canonical),
      action: { planId: row.planId, nombre: row.nombre, changes },
    }] : [];
  });
  let applied = 0;
  if (apply) for (const { row, merged } of pending) {
    if (!(await port.replace(row, merged))) {
      throw new Error('Cambio concurrente en Plan.features; vuelve a inspeccionar el catálogo.');
    }
    applied++;
  }
  return { actions: pending.map(entry => entry.action), applied };
}
