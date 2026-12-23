/**
 * @description Sincroniza solo `Plan.features` con la definición canónica de
 * `prisma/seed/plans-seed.ts`.
 *
 * Importante: NO toca `TenantLicense.features` porque eso es un snapshot legacy
 * y la arquitectura nueva resuelve permisos desde `Plan.features` +
 * `TenantLicense.featureOverrides`.
 *
 * Uso: pnpm tsx scripts/sync-plan-features.ts --dry-run (por defecto)
 * Escritura explícita: añade --apply.
 */

import { createPrismaClient } from '@/lib/db/create-prisma-client';
import { applyRequested, runCatalogSync, type CatalogPort } from '../src/features/planes/catalog-apply';
import { normalizarPlanFeatures } from '../src/features/planes/catalog-sync';
import type { PrismaClient, Prisma } from '../src/generated/prisma/client';
import {
  PLAN_BASICO_FEATURES,
  PLAN_EMPRESARIAL_FEATURES,
  PLAN_PROFESIONAL_FEATURES,
} from '../prisma/seed/plans-seed';

const FEATURES_BY_PLAN_NAME: Record<string, Record<string, boolean>> = {
  'Básico': PLAN_BASICO_FEATURES,
  'Profesional': PLAN_PROFESIONAL_FEATURES,
  'Empresarial': PLAN_EMPRESARIAL_FEATURES,
};

export function createPrismaCatalogPort(
  prisma: PrismaClient, where: Prisma.PlanWhereInput = {},
): CatalogPort {
  return {
    list: () => prisma.plan.findMany({ where, select: { planId: true, nombre: true, features: true } }),
    replace: async (row, features) => (await prisma.plan.updateMany({
      where: { planId: row.planId, nombre: row.nombre, features: {
        equals: normalizarPlanFeatures(row.features),
      } },
      data: { features },
    })).count === 1,
  };
}

export async function main(args = process.argv.slice(2)) {
  const apply = applyRequested(args);
  const prisma = createPrismaClient();
  try {
    const result = await runCatalogSync(createPrismaCatalogPort(prisma), FEATURES_BY_PLAN_NAME, apply);
    for (const { nombre, changes } of result.actions) {
      console.log(`${nombre}: ${changes.length} cambio(s)`);
    }
    console.log(apply ? `Planes actualizados: ${result.applied}` : 'Dry-run: sin escrituras.');
  } finally {
    await prisma.$disconnect();
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
