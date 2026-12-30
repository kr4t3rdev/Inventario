import { createHash } from 'node:crypto'

export type PrivateBackupScope =
  | { kind: 'tenant-documental'; tenantId: string }
  | { kind: 'global' }
  | { kind: 'visual-config' }

export interface PrivateBackupReceipt {
  objectKey: string
  scope: PrivateBackupScope
  format: 'age-v1'
  evidence: 'readback_ok'
  ciphertextBytes: number
  ciphertextSha256: string
}

// Separate from BackupStorage: no delete, listing or public/download URL capability.
export interface PrivateBackupWriterPorts {
  sealAge(payload: Buffer): Promise<Buffer>
  putNew(key: string, ciphertext: Buffer): Promise<void>
  readback(key: string): Promise<AsyncIterable<Uint8Array>>
  record(receipt: PrivateBackupReceipt): Promise<void>
}

const ID = /^[A-Za-z0-9_-]{1,80}$/
const AGE_HEADER = Buffer.from('age-encryption.org/v1\n')

/** Only the injected provider can attest actual age encryption; the header is a format check. */
export async function writePrivateBackup(
  input: { backupId: string; scope: PrivateBackupScope; payload: Buffer },
  ports: PrivateBackupWriterPorts,
): Promise<PrivateBackupReceipt> {
  const { backupId, scope, payload } = input
  const knownScope = scope && typeof scope === 'object' && (scope.kind === 'tenant-documental'
    ? typeof scope.tenantId === 'string' && ID.test(scope.tenantId)
    : (scope.kind === 'global' || scope.kind === 'visual-config') && !('tenantId' in scope))
  if (typeof backupId !== 'string' || !ID.test(backupId) || !knownScope || !Buffer.isBuffer(payload) || payload.length === 0) {
    throw new Error('Invalid private backup input')
  }
  const stableScope: PrivateBackupScope = scope.kind === 'tenant-documental'
    ? { kind: scope.kind, tenantId: scope.tenantId } : { kind: scope.kind }
  // Private identifier; not a URL. Namespaces do not mix with pg_dump archives.
  const objectKey = `app-backups/v1/${stableScope.kind}/${backupId}.age`
  let ciphertext: Buffer
  try {
    ciphertext = await ports.sealAge(payload)
  } catch {
    throw new Error('Private backup sealing failed')
  }
  if (!Buffer.isBuffer(ciphertext) || ciphertext.length <= AGE_HEADER.length ||
      !ciphertext.subarray(0, AGE_HEADER.length).equals(AGE_HEADER) || ciphertext.equals(payload)) {
    throw new Error('Invalid sealed backup format')
  }
  const ciphertextBytes = ciphertext.length
  const ciphertextSha256 = createHash('sha256').update(ciphertext).digest('hex')
  try {
    // putNew must reject an existing key rather than overwrite it.
    await ports.putNew(objectKey, ciphertext)
  } catch {
    throw new Error('Private backup upload failed')
  }

  const readHash = createHash('sha256')
  let readBytes = 0
  try {
    for await (const chunk of await ports.readback(objectKey)) {
      if (!(chunk instanceof Uint8Array)) throw new Error('Invalid readback chunk')
      readBytes += chunk.byteLength
      if (readBytes > ciphertextBytes) throw new Error('Unexpected readback length')
      readHash.update(chunk)
    }
  } catch {
    throw new Error('Private backup readback failed')
  }
  if (readBytes !== ciphertextBytes || readHash.digest('hex') !== ciphertextSha256) {
    throw new Error('Private backup readback mismatch')
  }
  const receipt: PrivateBackupReceipt = {
    objectKey, scope: stableScope, format: 'age-v1', evidence: 'readback_ok', ciphertextBytes, ciphertextSha256,
  }
  try {
    await ports.record(receipt)
  } catch {
    // Keep the private object for reconciliation; this port has no delete operation.
    throw new Error('Private backup evidence recording failed')
  }
  return receipt
}
