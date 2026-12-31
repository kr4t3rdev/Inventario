import { S3Client } from '@aws-sdk/client-s3'
import { createAgeSealer } from './age-sealer'
import { createPrivateS3SdkTransport } from './private-s3-sdk-transport'
import type { PrivateBackupWriterPorts } from './private-backup-writer'

/** Explicit, server-only configuration. Never derived from ambient SDK credentials. */
export interface PrivateR2Config {
  mode: 'private-r2'
  accountId: string
  bucket: string
  ageRecipient: string
  accessKeyId: string
  secretAccessKey: string
}

const CONFIG_KEYS = ['accessKeyId', 'accountId', 'ageRecipient', 'bucket', 'mode', 'secretAccessKey']
const ACCOUNT_ID = /^[a-f0-9]{32}$/
const BUCKET = /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/
const CREDENTIAL = /^[!-~]{1,256}$/

function validCredential(value: unknown): value is string {
  return typeof value === 'string' && value.trim() === value && CREDENTIAL.test(value)
}

/** Requires a receipt recorder; caller remains responsible for durable evidence and closing. */
export function createPrivateR2Writer(
  config: PrivateR2Config,
  record: PrivateBackupWriterPorts['record'],
): { ports: PrivateBackupWriterPorts; close(): void } {
  if (!config || typeof config !== 'object' || Object.keys(config).length !== CONFIG_KEYS.length ||
      !CONFIG_KEYS.every(key => Object.prototype.hasOwnProperty.call(config, key)) ||
      config.mode !== 'private-r2' || typeof config.accountId !== 'string' ||
      config.accountId.length !== 32 || !ACCOUNT_ID.test(config.accountId) ||
      typeof config.bucket !== 'string' || config.bucket.trim() !== config.bucket || !BUCKET.test(config.bucket) ||
      typeof config.ageRecipient !== 'string' || config.ageRecipient.length !== 62 ||
      !validCredential(config.accessKeyId) || !validCredential(config.secretAccessKey) ||
      typeof record !== 'function') {
    throw new Error('Invalid private R2 configuration')
  }

  // Validate recipient before constructing a client; no private age identity is accepted.
  const sealAge = createAgeSealer(config.ageRecipient)
  let client: S3Client | undefined
  try {
    client = new S3Client({
      endpoint: `https://${config.accountId}.r2.cloudflarestorage.com`,
      region: 'auto',
      forcePathStyle: true,
      maxAttempts: 1,
      // R2 does not support full-object CRC32; SHA-256 readback remains mandatory.
      requestChecksumCalculation: 'WHEN_REQUIRED',
      followRegionRedirects: false,
      credentials: { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey },
    })
    const activeClient = client
    const transport = createPrivateS3SdkTransport(config.bucket, activeClient)
    return {
      ports: { sealAge, ...transport, record },
      close() {
        try { activeClient.destroy() } catch { throw new Error('Private R2 writer close failed') }
      },
    }
  } catch {
    try { client?.destroy() } catch { /* preserve generic initialization failure */ }
    throw new Error('Private R2 writer initialization failed')
  }
}
