import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

describe('backup plan origin migration', () => {
  it('adds only nullable historical provenance without FK, default or backfill', () => {
    const sql = readFileSync('prisma/migrations/20261229110000_backup_log_origin_plan/migration.sql', 'utf8')
    const statements = sql.split('\n').filter(line => !line.startsWith('--')).join('\n').trim()
    expect(statements).toBe('ALTER TABLE "backup_logs" ADD COLUMN "originPlanId" TEXT;')
  })
})
