import type { Prisma } from '@/generated/prisma/client';

export type PlanFeatures = Record<string, boolean>;
export type StoredFeatures = Prisma.JsonObject;
export type StoredPlan = { planId: string; nombre: string; features: StoredFeatures };
export type PlanCatalog = Record<string, PlanFeatures>;
export type FeatureChange = { key: string; before?: Prisma.JsonValue; after: boolean };
export type PlanSyncAction = { planId: string; nombre: string; changes: FeatureChange[] };

/** Rechaza JSON no-objeto para no sustituir accidentalmente datos existentes. */
export function normalizarPlanFeatures(value: Prisma.JsonValue): StoredFeatures {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError('Plan.features debe ser un objeto JSON.');
  }
  return { ...value };
}

/** Solo el catálogo canónico prevalece; las claves desconocidas se conservan. */
export function mergePlanFeatures(stored: StoredFeatures, canonical: PlanFeatures): StoredFeatures {
  return { ...stored, ...canonical };
}

/** Calcula cambios deterministas sobre las claves propias del catálogo. */
export function diffPlanFeatures(stored: StoredFeatures, canonical: PlanFeatures): FeatureChange[] {
  return Object.entries(canonical).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
    .flatMap(([key, after]) => {
      const before = Object.prototype.hasOwnProperty.call(stored, key) ? stored[key] : undefined;
      return before === after ? [] : [{ key, before, after }];
    });
}

/** Inspección pura: nunca planifica escrituras a planes sin catálogo propio. */
export function planCatalogSync(plans: StoredPlan[], catalog: PlanCatalog): PlanSyncAction[] {
  return plans.flatMap(({ planId, nombre, features }) => {
    if (!Object.prototype.hasOwnProperty.call(catalog, nombre)) return [];
    const changes = diffPlanFeatures(features, catalog[nombre]);
    return changes.length ? [{ planId, nombre, changes }] : [];
  });
}
