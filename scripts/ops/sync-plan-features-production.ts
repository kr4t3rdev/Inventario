/**
 * @description Alinea `Plan.features` en producción con la definición
 * canónica de `prisma/seed/plans-seed.ts` usando SQL directo vía `pg`.
 *
 * Uso:
 *   DATABASE_URL=... pnpm tsx scripts/ops/sync-plan-features-production.ts --dry-run
 * Escribe exclusivamente con --apply.
 */

import pg from 'pg';
import { applyRequested, runCatalogSync, type CatalogRow } from '../../src/features/planes/catalog-apply';

import {
  PLAN_BASICO_FEATURES,
  PLAN_EMPRESARIAL_FEATURES,
  PLAN_PROFESIONAL_FEATURES,
} from '../../prisma/seed/plans-seed';

const { Pool } = pg;

const FEATURES_BY_PLAN_NAME: Record<string, Record<string, boolean>> = {
  'Básico': PLAN_BASICO_FEATURES,
  Profesional: PLAN_PROFESIONAL_FEATURES,
  Empresarial: PLAN_EMPRESARIAL_FEATURES,
};

/**
 * @description Devuelve los presets canónicos por nombre de plan.
 * @returns {Record<string, Record<string, boolean>>} Features canónicos.
 */
export function getCanonicalPlanFeatures(): Record<string, Record<string, boolean>> {
  return FEATURES_BY_PLAN_NAME;
}

export async function main(args = process.argv.slice(2)) {
  const apply = applyRequested(args);
  const connectionString = process.env.DATABASE_URL;

  if (!connectionString) {
    throw new Error('DATABASE_URL es requerido');
  }

  const pool = new Pool({
    connectionString,
    ssl: { rejectUnauthorized: false },
  });

  try {
    const result = await runCatalogSync({
      list: async () => (await pool.query<CatalogRow>(
        'SELECT "planId", nombre, features FROM "Plan" ORDER BY precio ASC',
      )).rows,
      replace: async (row, features) => (await pool.query(
        'UPDATE "Plan" SET features = $1::jsonb WHERE "planId" = $2 AND nombre = $3 AND features = $4::jsonb',
        [JSON.stringify(features), row.planId, row.nombre, JSON.stringify(row.features)],
      )).rowCount === 1,
    }, getCanonicalPlanFeatures(), apply);
    for (const { nombre, changes } of result.actions) {
      console.log(`${nombre}: ${changes.length} cambio(s)`);
    }
    console.log(apply ? `Planes actualizados: ${result.applied}` : 'Dry-run: sin escrituras.');
  } finally {
    await pool.end();
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error('❌ Error alineando Plan.features en producción:', error);
    process.exit(1);
  });
}
