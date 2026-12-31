import { readFileSync } from 'node:fs'
import { Client } from 'pg'
import { beforeAll, describe, expect, it } from 'vitest'
import { prisma } from '@/lib/prisma'
import { assertDisposableDatabase, assertDisposableDatabaseIdentity } from '../../../../scripts/ci/disposable-database.mjs'

assertDisposableDatabase(process.env)

beforeAll(async () => {
  const [identity] = await prisma.$queryRaw<Array<{ databaseName: string; roleName: string; serverPort: number }>>`
    SELECT current_database() AS "databaseName", current_user AS "roleName", inet_server_port() AS "serverPort"
  `
  assertDisposableDatabaseIdentity(identity, process.env)
})

describe('backup log plan provenance (disposable database)', () => {
  it('preserves historical fixture rows when applying the exact migration in pg_temp', async () => {
    const connectionString = assertDisposableDatabase(process.env)
    const client = new Client({ connectionString, ssl: false })
    await client.connect()
    try {
      const identity = await client.query(`SELECT current_database() AS "databaseName",
        current_user AS "roleName", inet_server_port() AS "serverPort"`)
      assertDisposableDatabaseIdentity(identity.rows[0], process.env)
      await client.query('BEGIN')
      try {
        await client.query(`CREATE TEMP TABLE backup_logs (
          "backupLogId" TEXT PRIMARY KEY, "status" TEXT NOT NULL, "fileName" TEXT, "fileSize" INTEGER,
          "type" TEXT NOT NULL, "tenantId" TEXT, "createdBy" TEXT NOT NULL
        ) ON COMMIT DROP`)
        await client.query('SET LOCAL search_path TO pg_temp')
        const target = await client.query(`SELECT
          to_regclass('backup_logs') = to_regclass('pg_temp.backup_logs') AND
          EXISTS (SELECT 1 FROM pg_class WHERE oid = to_regclass('pg_temp.backup_logs')
            AND relnamespace = pg_my_temp_schema() AND relpersistence = 't') AS isolated`)
        expect(target.rows).toEqual([{ isolated: true }])
        await client.query(`INSERT INTO pg_temp.backup_logs VALUES
          ('qa-legacy-a', 'completed', 'qa-a.gz', 12, 'tenant', 'qa-tenant', 'qa-actor'),
          ('qa-legacy-b', 'failed', NULL, NULL, 'full', NULL, 'qa-actor')`)
        const before = await client.query('SELECT * FROM pg_temp.backup_logs ORDER BY "backupLogId"')
        const sql = readFileSync('prisma/migrations/20261229110000_backup_log_origin_plan/migration.sql', 'utf8')
        expect(sql).toBe('-- Preserve legacy logs without inferring their originating plan.\nALTER TABLE "backup_logs" ADD COLUMN "originPlanId" TEXT;\n')
        await client.query(sql)
        const after = await client.query('SELECT * FROM pg_temp.backup_logs ORDER BY "backupLogId"')
        expect(after.rows).toEqual(before.rows.map(row => ({ ...row, originPlanId: null })))
        expect(after.rowCount).toBe(2)
      } finally {
        await client.query('ROLLBACK')
      }
      expect((await client.query("SELECT to_regclass('pg_temp.backup_logs') AS target")).rows)
        .toEqual([{ target: null }])
    } finally {
      await client.end()
    }
  })

  it('persists two originating plans in the same scope independently of legacy-style logs', async () => {
    const suffix = crypto.randomUUID()
    const user = await prisma.user.create({ data: {
      name: 'qa-backup-origin-' + suffix, email: suffix + '@test.invalid',
      password: 'synthetic-only', role: 'regularUser', isActive: true,
    } })
    const tenant = await prisma.tenant.create({
      data: { nombre: 'qa-backup-origin-' + suffix, slug: 'qa-backup-origin-' + suffix },
    })
    const planData = {
      type: 'tenant' as const, tenantId: tenant.tenantId, schedule: 'daily',
      enabled: false, createdBy: user.userId,
    }
    const planA = await prisma.backupPlan.create({ data: planData })
    const planB = await prisma.backupPlan.create({ data: planData })
    const logData = {
      type: 'tenant' as const, tenantId: tenant.tenantId,
      status: 'completed' as const, createdBy: user.userId,
    }
    const a = await prisma.backupLog.create({ data: { ...logData, originPlanId: planA.backupPlanId } })
    const b = await prisma.backupLog.create({ data: { ...logData, originPlanId: planB.backupPlanId } })
    const legacyStyle = await prisma.backupLog.create({ data: logData })
    // A synthetic origin whose plan is absent represents a retired configuration.
    // No plan or backup is removed by this test.
    const retired = await prisma.backupLog.create({
      data: { ...logData, originPlanId: 'qa-retired-plan-' + suffix },
    })
    const imported = await prisma.backupLog.create({
      data: { ...logData, type: 'imported' },
    })
    const persisted = await prisma.backupLog.findMany({
      where: { backupLogId: { in: [a.backupLogId, b.backupLogId, legacyStyle.backupLogId, imported.backupLogId, retired.backupLogId] } },
      select: { backupLogId: true, originPlanId: true, tenantId: true },
    })
    expect(persisted).toHaveLength(5)
    expect(persisted).toEqual(expect.arrayContaining([
      { backupLogId: a.backupLogId, originPlanId: planA.backupPlanId, tenantId: tenant.tenantId },
      { backupLogId: b.backupLogId, originPlanId: planB.backupPlanId, tenantId: tenant.tenantId },
      { backupLogId: legacyStyle.backupLogId, originPlanId: null, tenantId: tenant.tenantId },
      { backupLogId: imported.backupLogId, originPlanId: null, tenantId: tenant.tenantId },
      { backupLogId: retired.backupLogId, originPlanId: 'qa-retired-plan-' + suffix, tenantId: tenant.tenantId },
    ]))
  })
})
