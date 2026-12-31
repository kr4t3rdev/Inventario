import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Client } from 'pg'
import { expect, it } from 'vitest'
import { assertDisposableDatabase, assertDisposableDatabaseIdentity } from '../../../scripts/ci/disposable-database.mjs'

const { runSnapshotMigrationStatus } = require('../../../scripts/check-prisma-migration-status.cjs')

assertDisposableDatabase(process.env)

it('Prisma7 status uses the verified snapshot migrations rather than the project config', async () => {
  const connectionString = assertDisposableDatabase(process.env)
  const client = new Client({ connectionString, ssl: false })
  const temp = mkdtempSync(join(tmpdir(), 'qa-prisma7-status-'))
  const marker = '20991231000000_qa_snapshot_pending_never_apply'
  try {
    await client.connect()
    const identity = await client.query(`SELECT current_database() AS "databaseName",
      current_user AS "roleName", inet_server_port() AS "serverPort"`)
    assertDisposableDatabaseIdentity(identity.rows[0], process.env)
    const history = () => client.query(`SELECT migration_name, checksum, finished_at, rolled_back_at
      FROM _prisma_migrations ORDER BY migration_name, started_at`)
    const before = await history()
    const prisma = join(temp, 'prisma')
    mkdirSync(prisma)
    cpSync('prisma/schema.prisma', join(prisma, 'schema.prisma'))
    cpSync('prisma/migrations', join(prisma, 'migrations'), { recursive: true })

    const result = runSnapshotMigrationStatus(temp, connectionString, 'pipe')
    expect(result.error).toBeUndefined()
    expect(result.status).toBe(0)
    const config = readFileSync(join(temp, 'prisma.config.mjs'), 'utf8')
    expect(config).not.toContain(connectionString)

    // This marker exists only in the temporary snapshot; status must detect it without executing its SQL.
    const pendingDir = join(prisma, 'migrations', marker)
    mkdirSync(pendingDir)
    writeFileSync(join(pendingDir, 'migration.sql'), '-- synthetic pending marker; never executed\n')
    const pending = runSnapshotMigrationStatus(temp, connectionString, 'pipe')
    expect(pending.error).toBeUndefined()
    expect(pending.status).toBe(1)
    expect(pending.stdout + pending.stderr).toContain(marker)
    expect(existsSync(join('prisma/migrations', marker))).toBe(false)
    const after = await history()
    expect(after.rows).toEqual(before.rows)
  } finally {
    try { await client.end() } finally { rmSync(temp, { recursive: true, force: true }) }
  }
}, 60000)
