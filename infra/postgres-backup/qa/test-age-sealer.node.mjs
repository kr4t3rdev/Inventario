import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createAgeSealer } from '../../../src/features/backups/storage/age-sealer.ts'
import { writePrivateBackup } from '../../../src/features/backups/storage/private-backup-writer.ts'

function withSyntheticIdentity(run) {
  const dir = mkdtempSync(join(tmpdir(), 'age-provider-qa-'))
  const identity = join(dir, 'identity')
  try {
    execFileSync('age-keygen', ['-o', identity], { stdio: 'ignore', timeout: 15_000 })
    const recipient = execFileSync('age-keygen', ['-y', identity], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 15_000 }).trim()
    return Promise.resolve(run(recipient, identity)).finally(() => rmSync(dir, { recursive: true, force: true }))
  } catch (error) {
    rmSync(dir, { recursive: true, force: true })
    throw error
  }
}

function decrypt(ciphertext, identity) {
  return execFileSync('age', ['-d', '-i', identity], { input: ciphertext, stdio: ['pipe', 'pipe', 'ignore'], maxBuffer: 1024 * 1024, timeout: 15_000 })
}

const payload = Buffer.from('synthetic app backup document')

test('real age roundtrip through private writer and readback evidence', async () => {
  await withSyntheticIdentity(async (recipient, identity) => {
    const objects = new Map()
    const ports = {
      sealAge: createAgeSealer(recipient),
      putNew: async (key, bytes) => { assert.ok(!objects.has(key)); objects.set(key, Buffer.from(bytes)) },
      readback: async key => (async function* () { yield objects.get(key) })(),
      record: async receipt => { assert.equal(receipt.evidence, 'readback_ok') },
    }
    const input = { backupId: 'qa-age-copy', scope: { kind: 'global' }, payload }
    const receipt = await writePrivateBackup(input, ports)
    const ciphertext = objects.get(receipt.objectKey)
    assert.equal(ciphertext.subarray(0, 22).toString(), 'age-encryption.org/v1\n')
    assert.equal(receipt.ciphertextBytes, ciphertext.length)
    assert.equal(receipt.ciphertextSha256, createHash('sha256').update(ciphertext).digest('hex'))
    assert.notDeepEqual(ciphertext, payload)
    assert.deepEqual(decrypt(ciphertext, identity), payload)
    // A post-upload failure never removes the recoverable synthetic object.
    const failedKey = 'app-backups/v1/global/qa-age-record-fails.age'
    await assert.rejects(writePrivateBackup({ ...input, backupId: 'qa-age-record-fails' }, {
      ...ports, record: async () => { throw new Error('synthetic record failure') },
    }), /evidence recording failed/)
    assert.deepEqual(decrypt(objects.get(failedKey), identity), payload)
    assert.deepEqual(decrypt(ciphertext, identity), payload)
  })
})

test('real age rejects an invalid checksum without modifying input or uploading', async () => {
  await withSyntheticIdentity(async recipient => {
    const invalid = recipient.slice(0, -1) + (recipient.endsWith('q') ? 'p' : 'q')
    const original = Buffer.from(payload)
    await assert.rejects(writePrivateBackup({ backupId: 'qa-invalid', scope: { kind: 'global' }, payload }, {
      sealAge: createAgeSealer(invalid),
      putNew: async () => assert.fail('failed seal must never upload'),
      readback: async () => assert.fail('failed seal must never readback'),
      record: async () => assert.fail('failed seal must never record'),
    }), /sealing failed/)
    assert.deepEqual(payload, original)
  })
})

test('invalid recipient and empty or oversized payload fail before starting age', async () => {
  assert.throws(() => createAgeSealer('not-a-recipient'), /Invalid age recipient/)
  const seal = createAgeSealer('age1' + 'q'.repeat(58))
  await assert.rejects(seal(Buffer.alloc(0)), /Invalid age payload size/)
  await assert.rejects(seal(Buffer.alloc(64 * 1024 * 1024 + 1)), /Invalid age payload size/)
})
