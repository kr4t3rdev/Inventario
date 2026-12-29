import { createHash, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { Client } from 'pg'
import { expect, it } from 'vitest'
import { assertDisposableDatabase, assertDisposableDatabaseIdentity } from '../../../../scripts/ci/disposable-database.mjs'

const migration = readFileSync('prisma/migrations/20261229105900_backup_models_baseline/migration.sql', 'utf8')

async function withOwnSchema(run: (client: Client) => Promise<void>) {
  const connectionString = assertDisposableDatabase(process.env)
  expect(createHash('sha256').update(migration).digest('hex'))
    .toBe('7f278275b880e8cf1eeeee76d7525b426f3a2a2eb9634d8f6bea709f403ad403')
  const client = new Client({ connectionString, ssl: false })
  await client.connect()
  try {
    const identity = await client.query(`SELECT current_database() AS "databaseName",
      current_user AS "roleName", inet_server_port() AS "serverPort"`)
    assertDisposableDatabaseIdentity(identity.rows[0], process.env)
    const schema = 'qa_backup_baseline_' + randomUUID().replaceAll('-', '')
    await client.query('BEGIN')
    try {
      await client.query(`CREATE SCHEMA "${schema}"; SET LOCAL search_path TO "${schema}"`)
      expect((await client.query('SELECT current_schema() AS name')).rows).toEqual([{ name: schema }])
      // Only synthetic FK targets are needed for the historical schema.
      await client.query(`
        CREATE TABLE "User" ("userId" TEXT PRIMARY KEY);
        CREATE TABLE tenants ("tenantId" TEXT PRIMARY KEY);
        INSERT INTO "User" VALUES ('qa-actor');
        INSERT INTO tenants VALUES ('qa-tenant');
      `)
      await run(client)
    } finally {
      await client.query('ROLLBACK')
    }
    expect((await client.query('SELECT to_regnamespace($1) AS target', [schema])).rows)
      .toEqual([{ target: null }])
  } finally {
    await client.end()
  }
}

async function snapshot(client: Client) {
  const logs = await client.query('SELECT to_jsonb(t) AS row FROM backup_logs t ORDER BY "backupLogId"')
  const plans = await client.query('SELECT to_jsonb(t) AS row FROM backup_plans t ORDER BY "backupPlanId"')
  const columns = await client.query(`SELECT table_name,column_name,data_type,is_nullable,column_default
    FROM information_schema.columns WHERE table_schema = current_schema()
      AND table_name IN ('backup_logs','backup_plans') ORDER BY table_name,column_name`)
  const constraints = await client.query(`SELECT conname, pg_get_constraintdef(oid) AS definition
    FROM pg_constraint WHERE connamespace = current_schema()::regnamespace ORDER BY conname`)
  const indexes = await client.query(`SELECT indexname,indexdef FROM pg_indexes
    WHERE schemaname = current_schema() ORDER BY indexname`)
  const enums = await client.query(`SELECT typname,enumlabel,enumsortorder FROM pg_type
    JOIN pg_enum ON enumtypid = pg_type.oid WHERE typnamespace = current_schema()::regnamespace
    ORDER BY typname,enumsortorder`)
  return { logs: logs.rows, plans: plans.rows, columns: columns.rows, constraints: constraints.rows, indexes: indexes.rows, enums: enums.rows }
}

async function fixtures(client: Client) {
  await client.query(`
    INSERT INTO backup_plans ("backupPlanId","type","tenantId","schedule","createdBy","updatedAt")
      VALUES ('qa-plan','tenant','qa-tenant','daily','qa-actor',CURRENT_TIMESTAMP);
    INSERT INTO backup_logs ("backupLogId","type","tenantId","status","fileName","fileSize","createdBy")
      VALUES ('qa-log','tenant','qa-tenant','completed','qa-file.gz',42,'qa-actor');
  `)
}

async function rejectsBaseline(client: Client, expected: string) {
  await client.query('SAVEPOINT qa_reconcile')
  try {
    await expect(client.query(migration)).rejects.toThrow(expected)
  } finally {
    await client.query('ROLLBACK TO SAVEPOINT qa_reconcile')
  }
}

it('creates canonical missing backup models in the empty historical fixture', async () => {
  await withOwnSchema(async client => {
    await client.query(migration)
    await fixtures(client)
    expect((await client.query('SELECT enabled, retention FROM backup_plans WHERE "backupPlanId" = \'qa-plan\'')).rows)
      .toEqual([{ enabled: true, retention: 30 }])
    expect((await client.query('SELECT "fileSize",status FROM backup_logs WHERE "backupLogId" = \'qa-log\'')).rows)
      .toEqual([{ fileSize: 42, status: 'completed' }])
  })
})

it('adopts preexisting canonical models without changing their synthetic history', async () => {
  await withOwnSchema(async client => {
    await client.query(migration)
    await fixtures(client)
    const before = await snapshot(client)
    await client.query(migration)
    expect(await snapshot(client)).toEqual(before)
  })
})

it('rejects partial history instead of silently fabricating missing objects', async () => {
  await withOwnSchema(async client => {
    await client.query('CREATE TYPE "BackupType" AS ENUM (\'full\')')
    await rejectsBaseline(client, 'partial history')
    const state = await client.query(`SELECT to_regclass('backup_logs') AS logs,
      to_regclass('backup_plans') AS plans, enum_range(NULL::"BackupType")::text AS labels`)
    expect(state.rows).toEqual([{ logs: null, plans: null, labels: '{full}' }])
  })
})

it.each([
  ['ALTER TYPE "BackupType" ADD VALUE \'qa_extra\'', 'incompatible enums'],
  ['ALTER TABLE backup_logs ALTER COLUMN status DROP NOT NULL', 'incompatible columns'],
  ['ALTER TABLE backup_plans ALTER COLUMN retention SET DEFAULT 99', 'incompatible columns'],
  ['ALTER TABLE backup_logs DROP CONSTRAINT "backup_logs_tenantId_fkey"', 'incompatible constraints'],
  ['ALTER INDEX "backup_logs_status_idx" RENAME TO "qa_wrong_idx"', 'incompatible indexes'],
] as const)('rejects incompatible historical fixture (%s)', async (mutation, error) => {
  await withOwnSchema(async client => {
    await client.query(migration)
    await fixtures(client)
    await client.query(mutation)
    const before = await snapshot(client)
    await rejectsBaseline(client, error)
    expect(await snapshot(client)).toEqual(before)
  })
})
