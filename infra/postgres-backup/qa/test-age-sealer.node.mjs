import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { gzipSync } from 'node:zlib'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createAgeSealer } from '../../../src/features/backups/storage/age-sealer.ts'
import { writePrivateBackup } from '../../../src/features/backups/storage/private-backup-writer.ts'
import { readVerifiedPrivateGlobalArchive } from '../../../src/features/backups/storage/private-backup-reader.ts'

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

test('opens the exact verified synthetic global archive only after bounded byte and digest checks', async () => {
  await withSyntheticIdentity(async (recipient, identity) => {
    const fixture = gzipSync(Buffer.from('-- synthetic QA archive only\nCREATE TABLE qa_example (id integer);\nINSERT INTO qa_example VALUES (7);'))
    let object
    let openCalls = 0
    const reads = []
    const input = { backupId: 'qa-global-reader', scope: { kind: 'global' }, payload: fixture }
    const receipt = await writePrivateBackup(input, {
      sealAge: createAgeSealer(recipient),
      putNew: async (key, bytes) => { assert.equal(key, 'app-backups/v1/global/qa-global-reader.age'); object = Buffer.from(bytes) },
      readback: async () => (async function* () { yield object })(),
      record: async () => {},
    })
    const ports = {
      readback: async key => {
        reads.push(key)
        return (async function* () { yield object.subarray(0, 20); yield object.subarray(20) })()
      },
      openAge: async bytes => { openCalls++; return decrypt(bytes, identity) },
    }
    const exact = await readVerifiedPrivateGlobalArchive(input.backupId, receipt, ports)
    assert.deepEqual(exact, fixture)
    assert.deepEqual(reads, [receipt.objectKey])
    assert.equal(openCalls, 1)

    for (const invalid of [
      { ...receipt, objectKey: 'app-backups/v1/global/other.age' },
      { ...receipt, scope: { kind: 'visual-config' } },
      { ...receipt, ciphertextBytes: 65 * 1024 * 1024 + 1 },
      { ...receipt, ciphertextSha256: 'invalid' },
    ]) {
      await assert.rejects(readVerifiedPrivateGlobalArchive(input.backupId, invalid, ports), /Invalid private global receipt/)
    }
    assert.equal(reads.length, 1)
    assert.equal(openCalls, 1)

    await assert.rejects(readVerifiedPrivateGlobalArchive(input.backupId, {
      ...receipt, ciphertextSha256: 'a'.repeat(64),
    }, ports), /evidence mismatch/)
    await assert.rejects(readVerifiedPrivateGlobalArchive(input.backupId, {
      ...receipt, ciphertextBytes: receipt.ciphertextBytes + 1,
    }, ports), /evidence mismatch/)
    await assert.rejects(readVerifiedPrivateGlobalArchive(input.backupId, {
      ...receipt, ciphertextBytes: receipt.ciphertextBytes - 1,
    }, ports), /archive read failed/)
    const corrupted = Buffer.from(object)
    corrupted[corrupted.length - 1] ^= 1
    await assert.rejects(readVerifiedPrivateGlobalArchive(input.backupId, receipt, {
      ...ports, readback: async () => (async function* () { yield corrupted })(),
    }), /evidence mismatch/)
    assert.equal(openCalls, 1)

    await assert.rejects(readVerifiedPrivateGlobalArchive(input.backupId, receipt, {
      ...ports, openAge: async () => { throw new Error('synthetic wrong identity') },
    }), /opening failed/)
    await assert.rejects(readVerifiedPrivateGlobalArchive(input.backupId, receipt, {
      ...ports, openAge: async () => Buffer.from('not gzip'),
    }), /Invalid private archive payload/)
    await withSyntheticIdentity(async (_otherRecipient, wrongIdentity) => {
      await assert.rejects(readVerifiedPrivateGlobalArchive(input.backupId, receipt, {
        ...ports, openAge: async bytes => decrypt(bytes, wrongIdentity),
      }), /opening failed/)
    })
    assert.deepEqual(decrypt(object, identity), fixture)
  })
})
