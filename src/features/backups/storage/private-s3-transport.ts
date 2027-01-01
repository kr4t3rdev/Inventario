import { S3ServiceException } from '@aws-sdk/client-s3'
import { PrivateBackupDiagnosticError, type PrivateBackupReason, type PrivateBackupWriterPorts } from './private-backup-writer'

type PutPrivateObject = {
  Bucket: string
  Key: string
  Body: Buffer
  ContentLength: number
  ContentType: 'application/octet-stream'
  IfNoneMatch: '*'
}
type GetPrivateObject = { Bucket: string; Key: string }

/** Structural subset of the official S3 client; no credentials or client configuration here. */
export interface PrivateS3ObjectClient {
  putObject(input: PutPrivateObject): Promise<unknown>
  getObject(input: GetPrivateObject): Promise<{ Body?: unknown }>
}

const BUCKET = /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/
const KEY = /^app-backups\/(?:v1\/(?:tenant-documental|global|visual-config)|v2\/global)\/[A-Za-z0-9_-]{1,80}\.age$/
const AGE_HEADER = Buffer.from('age-encryption.org/v1\n')
const MAX_CIPHERTEXT = 65 * 1024 * 1024

function validKey(key: string): boolean {
  return typeof key === 'string' && key.trim() === key && KEY.test(key)
}

function isAsyncStream(body: unknown): body is AsyncIterable<unknown> {
  return body !== null && typeof body === 'object' &&
    Symbol.asyncIterator in body && typeof body[Symbol.asyncIterator] === 'function'
}

async function* rawBytes(body: AsyncIterable<unknown>): AsyncIterable<Uint8Array> {
  try {
    for await (const chunk of body) {
      if (!(chunk instanceof Uint8Array)) throw new Error('Invalid body chunk')
      yield chunk
    }
  } catch {
    throw new Error('Private S3 readback failed')
  }
}

function putReason(error: unknown): PrivateBackupReason {
  // A prior attempt may have succeeded even when the final response rejects the write.
  if (!(error instanceof S3ServiceException) || error.$metadata.attempts !== 1) return 'ambiguous_put'
  switch (error.$metadata.httpStatusCode) {
    case 409: case 412: return 'conflict'
    case 400: return error.name === 'InvalidRequest' ? 'provider_invalid_request' :
      error.name === 'BadDigest' ? 'provider_bad_digest' : 'provider_400'
    case 401: return 'provider_401'
    case 403: return 'provider_403'
    case 404: return 'provider_404'
    case 405: return 'provider_405'
    case 413: return 'provider_413'
    case 422: return 'provider_rejected'
    case 501: return 'provider_not_implemented'
    default: return 'ambiguous_put'
  }
}

/** Single-object conditional transport; the writer, not ETag, verifies the bytes. */
export function createPrivateS3Transport(
  bucket: string, client: PrivateS3ObjectClient,
): Pick<PrivateBackupWriterPorts, 'putNew' | 'readback'> {
  if (typeof bucket !== 'string' || !BUCKET.test(bucket)) throw new Error('Invalid private S3 bucket')
  return {
    async putNew(key, ciphertext) {
      if (!validKey(key) || !Buffer.isBuffer(ciphertext) || ciphertext.length <= AGE_HEADER.length ||
          ciphertext.length > MAX_CIPHERTEXT || !ciphertext.subarray(0, AGE_HEADER.length).equals(AGE_HEADER)) {
        throw new PrivateBackupDiagnosticError('Invalid private S3 write', 'put', 'invalid_input')
      }
      try {
        // A preflight HEAD is not atomic. The server must evaluate this condition.
        await client.putObject({
          Bucket: bucket, Key: key, Body: ciphertext, ContentLength: ciphertext.length,
          ContentType: 'application/octet-stream', IfNoneMatch: '*',
        })
      } catch (error) {
        // Conflict or uncertain completion: never overwrite, downgrade or delete.
        throw new PrivateBackupDiagnosticError('Private S3 conditional put failed', 'put', putReason(error))
      }
    },
    async readback(key) {
      if (!validKey(key)) throw new Error('Invalid private S3 key')
      try {
        const { Body } = await client.getObject({ Bucket: bucket, Key: key })
        if (!isAsyncStream(Body)) throw new Error('Missing byte stream')
        return rawBytes(Body)
      } catch {
        throw new Error('Private S3 readback failed')
      }
    },
  }
}
