import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { Client } from 'pg'
import { expect, it } from 'vitest'
import { assertDisposableDatabase, assertDisposableDatabaseIdentity } from '../../../../scripts/ci/disposable-database.mjs'
import { renderBackupBaselinePreflight } from '../../../../scripts/ci/backup-baseline-preflight.mjs'

const migration = readFileSync('prisma/migrations/20261229105900_backup_models_baseline/migration.sql', 'utf8')
const preflight = renderBackupBaselinePreflight(migration)

async function catalog(client: Client) {
  const result = await client.query(`SELECT c.relname,a.attname,a.attnotnull,pg_catalog.format_type(a.atttypid,a.atttypmod) AS dtype
    FROM pg_catalog.pg_class c JOIN pg_catalog.pg_attribute a ON a.attrelid=c.oid
    WHERE c.relnamespace=current_schema()::regnamespace AND a.attnum>0 AND NOT a.attisdropped
    ORDER BY c.relname,a.attname`)
  const constraints = await client.query(`SELECT conname,pg_catalog.pg_get_constraintdef(oid) AS def
    FROM pg_catalog.pg_constraint WHERE connamespace=current_schema()::regnamespace ORDER BY conname`)
  const indexes = await client.query(`SELECT indexname,indexdef FROM pg_catalog.pg_indexes
    WHERE schemaname=current_schema() ORDER BY indexname`)
  const enums = await client.query(`SELECT typname,enumlabel,enumsortorder FROM pg_catalog.pg_type
    JOIN pg_catalog.pg_enum ON enumtypid=pg_type.oid WHERE typnamespace=current_schema()::regnamespace
    ORDER BY typname,enumsortorder`)
  return { columns: result.rows, constraints: constraints.rows, indexes: indexes.rows, enums: enums.rows }
}

it.each([
  ['canonical fixture', true, '', 'compatible'],
  ['structural drift', true, 'ALTER TABLE backup_logs ALTER COLUMN status DROP NOT NULL', 'incompatible'],
  ['partial history', false, 'CREATE TYPE "BackupType" AS ENUM (\'full\')', 'incompatible'],
  ['schema with neither backup object', false, '', 'no_comprobado'],
] as const)('%s: preflight is read-only and returns a fixed outcome', async (_name, create, mutation, expected) => {
  const connectionString = assertDisposableDatabase(process.env)
  const client = new Client({ connectionString, ssl: false })
  await client.connect()
  try {
    const identity = await client.query(`SELECT current_database() AS "databaseName",
      current_user AS "roleName", inet_server_port() AS "serverPort"`)
    assertDisposableDatabaseIdentity(identity.rows[0], process.env)
    const schema = 'qa_backup_preflight_' + randomUUID().replaceAll('-', '')
    // The fixture must be committed before BEGIN READ ONLY. Only this own
    // synthetic schema is examined, never the application's schema.
    await client.query('BEGIN')
    try {
      await client.query(`CREATE SCHEMA "${schema}"; SET LOCAL search_path TO "${schema}"`)
      expect((await client.query('SELECT current_schema() AS name')).rows).toEqual([{ name: schema }])
      if (create) {
        await client.query('CREATE TABLE "User" ("userId" TEXT PRIMARY KEY); CREATE TABLE tenants ("tenantId" TEXT PRIMARY KEY)')
        await client.query(migration)
      }
      if (mutation) await client.query(mutation)
      await client.query('COMMIT')
    } catch (error) {
      await client.query('ROLLBACK')
      throw error
    }
    try {
      await client.query(`SET search_path TO "${schema}"`)
      expect((await client.query('SELECT current_schema() AS name')).rows).toEqual([{ name: schema }])
      const before = await catalog(client)
      const raw = await client.query(preflight)
      const results = Array.isArray(raw) ? raw : [raw]
      const output = results.flatMap(result => result.rows)
      expect(output).toEqual([{ resultado: expected }])
      expect(await catalog(client)).toEqual(before)
    } finally {
      await client.query('ROLLBACK')
      // This schema belongs solely to this guarded, disposable fixture.
      await client.query(`DROP SCHEMA "${schema}" CASCADE`)
    }
  } finally {
    await client.end()
  }
})
