// @vitest-environment node
import { test } from 'vitest'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { execFileSync, spawnSync } from 'node:child_process'
import { fileURLToPath, URL } from 'node:url'
import { renderBackupBaselinePreflight } from '../backup-baseline-preflight.mjs'

const migration = readFileSync(new URL('../../../prisma/migrations/20261229105900_backup_models_baseline/migration.sql', import.meta.url), 'utf8')
const generator = fileURLToPath(new URL('../backup-baseline-preflight.mjs', import.meta.url))

test('uses the reviewed validator verbatim, with no creation or write statements', () => {
  const sql = renderBackupBaselinePreflight(migration)
  const from = migration.indexOf('  -- The same fail-closed signature')
  const to = migration.lastIndexOf('END;\n$baseline$;')
  assert.ok(sql.includes(migration.slice(from, to)))
  assert.ok(sql.includes(migration.slice(migration.indexOf('  -- Scope name resolution'), migration.indexOf('  IF present = 0 THEN'))))
  assert.match(sql, /^--[^\n]+\nBEGIN TRANSACTION READ ONLY;/)
  assert.match(sql, /transaction_read_only/)
  assert.match(sql, /ROLLBACK;\n$/)
  assert.doesNotMatch(sql, /\b(?:CREATE|ALTER|DROP|INSERT|UPDATE|DELETE|TRUNCATE|GRANT|REVOKE|COPY)\b/i)
  assert.match(sql, /WHEN 'compatible' THEN 'compatible'/)
  assert.match(sql, /WHEN 'incompatible' THEN 'incompatible'/)
  assert.match(sql, /ELSE 'no_comprobado'/)
})

test('rejects changed or unrecognized migration bytes', () => {
  for (const changed of ['', migration + '\n', migration.replace('incompatible indexes', 'changed')]) {
    assert.throws(() => renderBackupBaselinePreflight(changed), /no preflight generated/)
  }
})

test('CLI emits only the reviewed SQL and accepts no arguments', () => {
  assert.equal(execFileSync(process.execPath, [generator], { encoding: 'utf8' }), renderBackupBaselinePreflight(migration))
  const rejected = spawnSync(process.execPath, [generator, 'other-file'], { encoding: 'utf8' })
  assert.notEqual(rejected.status, 0)
  assert.equal(rejected.stdout, '')
})
