// Test-only fixed data, no input or storage/network access. Emits verified gzip bytes to CI.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { SQLBuilder } from '../../../src/features/backups/sql-builder.ts'
import { createAgeSealer } from '../../../src/features/backups/storage/age-sealer.ts'
import { writePrivateBackup } from '../../../src/features/backups/storage/private-backup-writer.ts'
import { readVerifiedPrivateGlobalArchive } from '../../../src/features/backups/storage/private-backup-reader.ts'

const table = {
  name: 'qa_app_format',
  columns: [
    { name: 'id', type: 'integer', nullable: false, defaultValue: null, isPrimaryKey: true },
    { name: 'label', type: 'text', nullable: true, defaultValue: null, isPrimaryKey: false },
  ],
  primaryKey: ['id'], indexes: ['CREATE INDEX qa_app_label_idx ON qa_app_format (label)'], foreignKeys: [],
}
const builder = new SQLBuilder()
const payload = gzipSync(Buffer.from([
  builder.generateTopComment('full', 1).replace(/-- Generated at: .*/, '-- Generated at: 2026-01-01T00:00:00.000Z'),
  builder.generateForeignKeyDisable(),
  builder.generateCreateTable(table),
  builder.generateCreateIndex(table.indexes[0]),
  builder.generateInsertBatch(table.name, table.columns, [[1, "O'Brien"], [2, 'Café'], [3, null]]),
  builder.generateForeignKeyEnable(),
  builder.generateComment('Backup complete'),
].join('\n')))

const dir = mkdtempSync(join(tmpdir(), 'qa-app-global-'))
const identity = join(dir, 'identity')
try {
  execFileSync('age-keygen', ['-o', identity], { stdio: 'ignore', timeout: 15_000 })
  const recipient = execFileSync('age-keygen', ['-y', identity], {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 15_000,
  }).trim()
  const id = 'qa-global-physical'
  const expectedKey = 'app-backups/v1/global/qa-global-physical.age'
  let object
  const readback = async key => {
    assert.equal(key, expectedKey)
    return (async function* () { yield object })()
  }
  const receipt = await writePrivateBackup({ backupId: id, scope: { kind: 'global' }, payload }, {
    sealAge: createAgeSealer(recipient),
    putNew: async (key, ciphertext) => { assert.equal(key, expectedKey); assert.equal(object, undefined); object = Buffer.from(ciphertext) },
    readback,
    record: async () => {},
  })
  const recovered = await readVerifiedPrivateGlobalArchive(id, receipt, {
    readback,
    openAge: async bytes => execFileSync('age', ['-d', '-i', identity], {
      input: bytes, stdio: ['pipe', 'pipe', 'ignore'], maxBuffer: 1024 * 1024, timeout: 15_000,
    }),
  })
  assert.deepEqual(recovered, payload)
  assert.ok(recovered.length < 8192)
  process.stdout.write(recovered)
} finally {
  rmSync(dir, { recursive: true, force: true })
}
