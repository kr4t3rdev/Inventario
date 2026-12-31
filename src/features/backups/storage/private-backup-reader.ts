import { createHash } from 'node:crypto'
import type { PrivateBackupReceipt, PrivateBackupWriterPorts } from './private-backup-writer'

const MAX_CIPHERTEXT = 65 * 1024 * 1024
const MAX_PAYLOAD = 64 * 1024 * 1024
const AGE_HEADER = Buffer.from('age-encryption.org/v1\n')

/** Internal preflight only: no credentials, listing, arbitrary destination or restore action. */
export async function readVerifiedPrivateGlobalArchive(
  backupId: string,
  receipt: PrivateBackupReceipt,
  ports: Pick<PrivateBackupWriterPorts, 'readback'> & { openAge(ciphertext: Buffer): Promise<Buffer> },
): Promise<Buffer> {
  if (typeof backupId !== 'string' || backupId.trim() !== backupId || !/^[A-Za-z0-9_-]{1,80}$/.test(backupId)) {
    throw new Error('Invalid private global receipt')
  }
  const key = `app-backups/v1/global/${backupId}.age`
  const bytes = receipt?.ciphertextBytes
  const digest = receipt?.ciphertextSha256
  if (receipt?.objectKey !== key || receipt.scope?.kind !== 'global' || 'tenantId' in receipt.scope ||
      receipt.format !== 'age-v1' || receipt.evidence !== 'readback_ok' ||
      typeof bytes !== 'number' || !Number.isSafeInteger(bytes) || bytes <= AGE_HEADER.length || bytes > MAX_CIPHERTEXT ||
      typeof digest !== 'string' || digest.length !== 64 || !/^[a-f0-9]{64}$/.test(digest)) {
    throw new Error('Invalid private global receipt')
  }

  // Fixed allocation from verified bounded metadata; copy each chunk before hashing.
  const ciphertext = Buffer.alloc(bytes)
  let received = 0
  try {
    for await (const chunk of await ports.readback(key)) {
      if (!(chunk instanceof Uint8Array) || chunk.byteLength === 0 || chunk.byteLength > bytes - received) {
        throw new Error('Invalid ciphertext stream')
      }
      ciphertext.set(chunk, received)
      received += chunk.byteLength
    }
  } catch {
    throw new Error('Private archive read failed')
  }
  if (received !== bytes || !ciphertext.subarray(0, AGE_HEADER.length).equals(AGE_HEADER) ||
      createHash('sha256').update(ciphertext).digest('hex') !== digest) {
    throw new Error('Private archive evidence mismatch')
  }

  let payload: Buffer
  try { payload = await ports.openAge(ciphertext) } catch { throw new Error('Private archive opening failed') }
  if (!Buffer.isBuffer(payload) || payload.length < 2 || payload.length > MAX_PAYLOAD ||
      payload[0] !== 0x1f || payload[1] !== 0x8b) {
    throw new Error('Invalid private archive payload')
  }
  // Gzip signature is only a format boundary, not restoration or DB consistency evidence.
  return payload
}
