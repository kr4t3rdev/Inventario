import { readFileSync } from 'node:fs'
import { createHash, randomUUID } from 'node:crypto'
import { Client } from 'pg'
import { describe, expect, it } from 'vitest'
import { prisma } from '@/lib/prisma'
import { assertDisposableDatabase, assertDisposableDatabaseIdentity } from '../../../../scripts/ci/disposable-database.mjs'

assertDisposableDatabase(process.env)

describe('private backup readback receipt DDL (disposable database)', () => {
  it('preserves historical rows and rejects incomplete or inconsistent evidence', async () => {
    const client = new Client({ connectionString: assertDisposableDatabase(process.env), ssl: false })
    await client.connect()
    try {
      const identity = await client.query(`SELECT current_database() AS "databaseName",
        current_user AS "roleName", inet_server_port() AS "serverPort"`)
      assertDisposableDatabaseIdentity(identity.rows[0], process.env)
      await client.query('BEGIN')
      try {
        await client.query(`CREATE TEMP TABLE backup_logs (
          "backupLogId" TEXT PRIMARY KEY, "originPlanId" TEXT, "type" TEXT NOT NULL,
          "tenantId" TEXT, "status" TEXT NOT NULL, "fileUrl" TEXT, "fileName" TEXT, "fileSize" INTEGER,
          "startedAt" TIMESTAMP(3) NOT NULL, "completedAt" TIMESTAMP(3)
        ) ON COMMIT DROP`)
        await client.query('SET LOCAL search_path TO pg_temp')
        const target = await client.query(`SELECT
          to_regclass('backup_logs') = to_regclass('pg_temp.backup_logs') AND
          EXISTS (SELECT 1 FROM pg_class WHERE oid = to_regclass('pg_temp.backup_logs')
            AND relnamespace = pg_my_temp_schema() AND relpersistence = 't') AS isolated`)
        expect(target.rows).toEqual([{ isolated: true }])
        await client.query(`INSERT INTO pg_temp.backup_logs VALUES
          ('qa-legacy', NULL, 'tenant', 'qa-tenant', 'completed', 'qa.gz', 'qa.gz', 10, '2020-01-01', '2020-01-02'),
          ('qa-receipt', 'qa-plan', 'full', NULL, 'running', NULL, NULL, NULL, '2020-01-01', NULL),
          ('qa-import', NULL, 'imported', NULL, 'completed', 'qa2.gz', 'qa2.gz', 10, '2020-01-01', '2020-01-02')`)
        const before = await client.query('SELECT * FROM pg_temp.backup_logs ORDER BY "backupLogId"')
        const sql = readFileSync('prisma/migrations/20261230140000_backup_private_readback_receipt/migration.sql', 'utf8')
        expect(createHash('sha256').update(sql).digest('hex')).toBe('ac4055dc6bea97459c93e78dcda9995cef1b5b1571632c6bfeea57fc140753b1')
        await client.query(sql)
        const after = await client.query('SELECT * FROM pg_temp.backup_logs ORDER BY "backupLogId"')
        expect(after.rows).toEqual(before.rows.map(row => ({
          ...row, privateObjectKey: null, privateFormat: null, privateCiphertextBytes: null,
          privateCiphertextSha256: null, privateReadbackAt: null,
        })))

        // Exact DDL must fail while leaving the synthetic row and transaction usable.
        const reject = async (statement: string) => {
          await client.query('SAVEPOINT receipt_rejected')
          try {
            await expect(client.query(statement)).rejects.toMatchObject({ code: '23514' })
          } finally {
            await client.query('ROLLBACK TO SAVEPOINT receipt_rejected')
            await client.query('RELEASE SAVEPOINT receipt_rejected')
          }
        }
        await reject(`UPDATE pg_temp.backup_logs SET "privateFormat"='age-v1' WHERE "backupLogId"='qa-receipt'`)
        await reject(`UPDATE pg_temp.backup_logs SET "status"='completed',
          "fileUrl"='app-backups/v1/global/qa-receipt.age' WHERE "backupLogId"='qa-receipt'`)
        const key = 'app-backups/v1/global/qa-receipt.age'
        const digest = 'a'.repeat(64)
        const done = await client.query(`UPDATE pg_temp.backup_logs SET
          "status"='completed', "completedAt"='2020-01-02', "fileUrl"=$1, "fileName"='qa-receipt.age',
          "fileSize"=120, "privateObjectKey"=$1, "privateFormat"='age-v1', "privateCiphertextBytes"=120,
          "privateCiphertextSha256"=$2, "privateReadbackAt"='2020-01-02'
          WHERE "backupLogId"='qa-receipt' AND "status"='running'
          RETURNING "backupLogId", "originPlanId", "privateObjectKey", "privateCiphertextSha256", "status"`,
          [key, digest])
        expect(done.rows).toEqual([{
          backupLogId: 'qa-receipt', originPlanId: 'qa-plan', privateObjectKey: key,
          privateCiphertextSha256: digest, status: 'completed',
        }])
        for (const change of [
          `"privateCiphertextSha256"='bad'`, `"privateCiphertextBytes"=0`,
          `"privateCiphertextBytes"=68157441`, `"privateFormat"='gzip'`,
          `"privateObjectKey"='https://qa.invalid'`, `"fileUrl"=NULL`, `"fileSize"=NULL`,
          `"fileName"='other.age'`, `"privateReadbackAt"='2019-01-01'`,
          `"privateReadbackAt"='2020-01-03'`, `"tenantId"='qa-tenant'`,
          `"type"='config'`, `"status"='failed'`, `"privateReadbackAt"=NULL`,
        ]) {
          await reject(`UPDATE pg_temp.backup_logs SET ${change} WHERE "backupLogId"='qa-receipt'`)
        }
        expect((await client.query(`SELECT "privateObjectKey", "privateCiphertextSha256", "status"
          FROM pg_temp.backup_logs WHERE "backupLogId"='qa-receipt'`)).rows)
          .toEqual([{ privateObjectKey: key, privateCiphertextSha256: digest, status: 'completed' }])
        const originalReceipt = await client.query('SELECT * FROM pg_temp.backup_logs ORDER BY "backupLogId"')
        await client.query(readFileSync('prisma/migrations/20270101163500_backup_native_global_receipt/migration.sql', 'utf8'))
        expect((await client.query('SELECT * FROM pg_temp.backup_logs ORDER BY "backupLogId"')).rows).toEqual(originalReceipt.rows)
        await reject(`UPDATE pg_temp.backup_logs SET "fileUrl"='app-backups/v2/global/qa-legacy.age' WHERE "backupLogId"='qa-legacy'`)
        await reject(`UPDATE pg_temp.backup_logs SET "privateFormat"='age-pgdump-v1' WHERE "backupLogId"='qa-receipt'`)
        await client.query(`UPDATE pg_temp.backup_logs SET "privateFormat"='age-pgdump-v1',
          "privateObjectKey"='app-backups/v2/global/qa-receipt.age', "fileUrl"='app-backups/v2/global/qa-receipt.age'
          WHERE "backupLogId"='qa-receipt'`)
        await reject(`UPDATE pg_temp.backup_logs SET "privateFormat"='age-v1' WHERE "backupLogId"='qa-receipt'`)
      } finally {
        await client.query('ROLLBACK')
      }
      expect((await client.query("SELECT to_regclass('pg_temp.backup_logs') AS target")).rows)
        .toEqual([{ target: null }])
    } finally {
      await client.end()
    }
  })
})

it('persists one complete receipt through the migrated Prisma model without overwriting it on retry', async () => {
  const [identity] = await prisma.$queryRaw<Array<{ databaseName: string; roleName: string; serverPort: number }>>`
    SELECT current_database() AS "databaseName", current_user AS "roleName", inet_server_port() AS "serverPort"
  `
  assertDisposableDatabaseIdentity(identity, process.env)
  const suffix = randomUUID()
  const user = await prisma.user.create({ data: {
    name: 'qa-private-receipt-' + suffix, email: suffix + '@test.invalid',
    password: 'synthetic-only', role: 'regularUser', isActive: true,
  } })
  const log = await prisma.backupLog.create({ data: {
    type: 'full', status: 'running', createdBy: user.userId, originPlanId: 'qa-plan-' + suffix,
  } })
  expect(log.privateReadbackAt).toBeNull()
  const key = 'app-backups/v1/global/' + log.backupLogId + '.age'
  const observedAt = new Date(log.startedAt.getTime() + 1000)
  const where = { backupLogId: log.backupLogId, status: 'running' as const, originPlanId: log.originPlanId }
  const data = {
    status: 'completed' as const, fileUrl: key, fileName: log.backupLogId + '.age', fileSize: 120,
    privateObjectKey: key, privateFormat: 'age-v1', privateCiphertextBytes: 120,
    privateCiphertextSha256: 'a'.repeat(64), privateReadbackAt: observedAt, completedAt: observedAt,
  }
  expect((await prisma.backupLog.updateMany({ where, data })).count).toBe(1)
  expect((await prisma.backupLog.updateMany({ where, data: { ...data, privateCiphertextSha256: 'b'.repeat(64) } })).count).toBe(0)
  const persisted = await prisma.backupLog.findUnique({ where: { backupLogId: log.backupLogId } })
  expect(persisted).toMatchObject({ ...data, originPlanId: log.originPlanId })
})
