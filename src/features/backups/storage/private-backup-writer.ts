import { createHash } from 'node:crypto'

export type PrivateBackupPhase = 'authorize' | 'configure' | 'claim' | 'log_create' |
  'validate' | 'discover' | 'export' | 'compress' | 'seal' | 'put' | 'readback' |
  'record' | 'receipt_verify' | 'complete'
export type PrivateBackupReason = 'failed' | 'invalid_input' | 'invalid_format' | 'size_limit' |
  'timeout' | 'conflict' | 'ambiguous_put' | 'provider_400' | 'provider_401' |
  'provider_403' | 'provider_404' | 'provider_405' | 'provider_413' | 'provider_rejected' | 'mismatch' |
  'provider_invalid_request' | 'provider_bad_digest' | 'provider_not_implemented' |
  'db_missing_table' | 'db_missing_column' | 'db_permission' | 'db_timeout' | 'db_type' | 'db_query'

/** Server-only fixed diagnostics; never retain a provider exception, SQL or payload. */
export class PrivateBackupDiagnosticError extends Error {
  readonly phase: PrivateBackupPhase
  readonly reason: PrivateBackupReason
  constructor(message: string, phase: PrivateBackupPhase, reason: PrivateBackupReason = 'failed') {
    super(message)
    this.phase = phase
    this.reason = reason
  }
}

function databaseReason(error: unknown): PrivateBackupReason {
  if (!(error instanceof Error) || error.name !== 'PrismaClientKnownRequestError' || !('code' in error)) return 'failed'
  if (error.code === 'P2024' || error.code === 'P2028') return 'db_timeout'
  if (error.code !== 'P2010') return 'db_query'
  const meta = 'meta' in error ? error.meta : null
  const code = meta && typeof meta === 'object' && 'code' in meta ? meta.code : null
  switch (code) {
    case '42P01': return 'db_missing_table'
    case '42703': return 'db_missing_column'
    case '42501': return 'db_permission'
    case '57014': return 'db_timeout'
    case '22P02': case '22003': return 'db_type'
    default: return 'db_query'
  }
}

export function privateBackupDiagnostic(error: unknown, phase: PrivateBackupPhase) {
  return error instanceof PrivateBackupDiagnosticError
    ? { phase: error.phase, reason: error.reason }
    : { phase, reason: databaseReason(error) }
}

function wrapFailure(error: unknown, phase: PrivateBackupPhase, message: string) {
  const diagnostic = privateBackupDiagnostic(error, phase)
  return new PrivateBackupDiagnosticError(message, phase, diagnostic.phase === phase ? diagnostic.reason : 'failed')
}

export type PrivateBackupScope =
  | { kind: 'tenant-documental'; tenantId: string }
  | { kind: 'global' }
  | { kind: 'visual-config' }

export interface PrivateBackupReceipt {
  objectKey: string
  scope: PrivateBackupScope
  format: 'age-v1' | 'age-pgdump-v1'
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
  input: { backupId: string; scope: PrivateBackupScope; payload: Buffer; payloadFormat?: 'pgdump' },
  ports: PrivateBackupWriterPorts,
): Promise<PrivateBackupReceipt> {
  const { backupId, scope, payload, payloadFormat } = input
  const native = payloadFormat === 'pgdump'
  const knownScope = scope && typeof scope === 'object' && (scope.kind === 'tenant-documental'
    ? typeof scope.tenantId === 'string' && ID.test(scope.tenantId)
    : (scope.kind === 'global' || scope.kind === 'visual-config') && !('tenantId' in scope))
  if (typeof backupId !== 'string' || !ID.test(backupId) || !knownScope || !Buffer.isBuffer(payload) || payload.length === 0 ||
      (payloadFormat !== undefined && (!native || scope.kind !== 'global' ||
        payload.length <= 5 || !payload.subarray(0, 5).equals(Buffer.from('PGDMP'))))) {
    throw new PrivateBackupDiagnosticError('Invalid private backup input', 'validate', 'invalid_input')
  }
  const stableScope: PrivateBackupScope = scope.kind === 'tenant-documental'
    ? { kind: scope.kind, tenantId: scope.tenantId } : { kind: scope.kind }
  // Native archives have a distinct namespace and receipt format; v1 is unchanged.
  const format = native ? 'age-pgdump-v1' : 'age-v1'
  const objectKey = `app-backups/${native ? 'v2' : 'v1'}/${stableScope.kind}/${backupId}.age`
  let ciphertext: Buffer
  try {
    ciphertext = await ports.sealAge(payload)
  } catch (error) {
    const reason = error instanceof Error && error.message === 'Invalid age payload size' ? 'size_limit' :
      error instanceof Error && error.message === 'Age sealing failed: timeout' ? 'timeout' : 'failed'
    throw new PrivateBackupDiagnosticError('Private backup sealing failed', 'seal', reason)
  }
  if (!Buffer.isBuffer(ciphertext) || ciphertext.length <= AGE_HEADER.length ||
      !ciphertext.subarray(0, AGE_HEADER.length).equals(AGE_HEADER) || ciphertext.equals(payload)) {
    throw new PrivateBackupDiagnosticError('Invalid sealed backup format', 'seal', 'invalid_format')
  }
  const ciphertextBytes = ciphertext.length
  const ciphertextSha256 = createHash('sha256').update(ciphertext).digest('hex')
  try {
    // putNew must reject an existing key rather than overwrite it.
    await ports.putNew(objectKey, ciphertext)
  } catch (error) {
    throw wrapFailure(error, 'put', 'Private backup upload failed')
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
    throw new PrivateBackupDiagnosticError('Private backup readback failed', 'readback')
  }
  if (readBytes !== ciphertextBytes || readHash.digest('hex') !== ciphertextSha256) {
    throw new PrivateBackupDiagnosticError('Private backup readback mismatch', 'readback', 'mismatch')
  }
  const receipt: PrivateBackupReceipt = {
    objectKey, scope: stableScope, format, evidence: 'readback_ok', ciphertextBytes, ciphertextSha256,
  }
  try {
    await ports.record(receipt)
  } catch {
    // Keep the private object for reconciliation; this port has no delete operation.
    throw new PrivateBackupDiagnosticError('Private backup evidence recording failed', 'record')
  }
  return receipt
}
