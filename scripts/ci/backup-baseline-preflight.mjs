import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

const migrationPath = new URL('../../prisma/migrations/20261229105900_backup_models_baseline/migration.sql', import.meta.url)
const expectedSha = '7f278275b880e8cf1eeeee76d7525b426f3a2a2eb9634d8f6bea709f403ad403'

export function renderBackupBaselinePreflight(migration) {
  if (createHash('sha256').update(migration).digest('hex') !== expectedSha) {
    throw new Error('Backup baseline is not the reviewed version; no preflight generated')
  }
  const scopeStart = migration.indexOf('  -- Scope name resolution')
  const createStart = migration.indexOf('  IF present = 0 THEN')
  const checksStart = migration.indexOf('  -- The same fail-closed signature')
  const checksEnd = migration.lastIndexOf('END;\n$baseline$;')
  if (!(scopeStart > 0 && createStart > scopeStart && checksStart > createStart && checksEnd > checksStart)) {
    throw new Error('Backup baseline structure not recognized; no preflight generated')
  }
  const presence = migration.slice(scopeStart, createStart)
  const checks = migration.slice(checksStart, checksEnd)

  return `-- Catalog-only preview of the reviewed backup baseline. Do not run in an open transaction.
BEGIN TRANSACTION READ ONLY;
DO $preflight$
DECLARE
  ns text := pg_catalog.current_schema();
  target oid := pg_catalog.current_schema()::pg_catalog.regnamespace;
  present integer;
  actual text[];
BEGIN
  PERFORM pg_catalog.set_config('backup_preflight.result', 'no_comprobado', true);
  IF pg_catalog.current_setting('transaction_read_only') <> 'on'
    OR pg_catalog.current_setting('server_version_num')::integer < 150000
    OR ns IS NULL OR ns IN ('pg_catalog', 'information_schema') OR ns LIKE 'pg_temp_%' THEN
    RETURN;
  END IF;
  BEGIN
${presence}
    IF present = 0 THEN
      RETURN;
    ELSIF present <> 4 THEN
      PERFORM pg_catalog.set_config('backup_preflight.result', 'incompatible', true);
      RETURN;
    END IF;
${checks}
    PERFORM pg_catalog.set_config('backup_preflight.result', 'compatible', true);
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE = 'P0001' AND SQLERRM IN (
      'backup baseline: incompatible table structure', 'backup baseline: incompatible enums',
      'backup baseline: incompatible columns', 'backup baseline: incompatible constraints',
      'backup baseline: incompatible indexes'
    ) THEN
      PERFORM pg_catalog.set_config('backup_preflight.result', 'incompatible', true);
    ELSE
      PERFORM pg_catalog.set_config('backup_preflight.result', 'no_comprobado', true);
    END IF;
  END;
END;
$preflight$;
SELECT CASE pg_catalog.current_setting('backup_preflight.result', true)
  WHEN 'compatible' THEN 'compatible'
  WHEN 'incompatible' THEN 'incompatible'
  ELSE 'no_comprobado'
END AS resultado;
ROLLBACK;
`
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  if (process.argv.length !== 2) throw new Error('No arguments accepted')
  process.stdout.write(renderBackupBaselinePreflight(readFileSync(migrationPath, 'utf8')))
}
