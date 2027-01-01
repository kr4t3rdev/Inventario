import { HeadBucketCommand, HeadObjectCommand, S3Client, S3ServiceException } from '@aws-sdk/client-s3'
import type { PrivateR2Config } from './private-r2-writer'

type PrivateR2AbsenceConfig = Pick<PrivateR2Config, 'mode' | 'accountId' | 'bucket' | 'accessKeyId' | 'secretAccessKey'>

const CONFIG_KEYS = ['mode', 'accountId', 'bucket', 'accessKeyId', 'secretAccessKey']
const KEY = /^app-backups\/v[12]\/global\/[A-Za-z0-9_-]{1,80}\.age$/
const validCredential = (value: unknown): value is string =>
  typeof value === 'string' && value.trim() === value && /^[!-~]{1,256}$/.test(value)

/** A bounded, exact HEAD-only proof. A missing bucket or ambiguous response is not an absent object. */
export function createPrivateR2AbsenceProbe(config: PrivateR2AbsenceConfig): (objectKey: string) => Promise<boolean> {
  if (!config || typeof config !== 'object' || Object.keys(config).length !== CONFIG_KEYS.length ||
      !CONFIG_KEYS.every(key => Object.prototype.hasOwnProperty.call(config, key)) ||
      config.mode !== 'private-r2' || typeof config.accountId !== 'string' ||
      config.accountId.length !== 32 || !/^[a-f0-9]{32}$/.test(config.accountId) ||
      typeof config.bucket !== 'string' || config.bucket.trim() !== config.bucket ||
      !/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(config.bucket) ||
      !validCredential(config.accessKeyId) || !validCredential(config.secretAccessKey)) {
    throw new Error('Invalid private R2 configuration')
  }
  const { accountId, bucket, accessKeyId, secretAccessKey } = config

  return async objectKey => {
    if (typeof objectKey !== 'string' || objectKey.trim() !== objectKey || !KEY.test(objectKey)) {
      throw new Error('Invalid private R2 global key')
    }
    try {
      const client = new S3Client({
        endpoint: `https://${accountId}.r2.cloudflarestorage.com`,
        region: 'auto', forcePathStyle: true, maxAttempts: 1, followRegionRedirects: false,
        credentials: { accessKeyId, secretAccessKey },
      })
      try {
        const options = { abortSignal: AbortSignal.timeout(8_000) }
        const confirmBucket = async () => {
          const response = await client.send(new HeadBucketCommand({ Bucket: bucket }), options)
          if (response.$metadata.httpStatusCode !== 200) throw new Error('Bucket unverified')
        }
        await confirmBucket()
        try {
          const response = await client.send(new HeadObjectCommand({ Bucket: bucket, Key: objectKey }), options)
          if (response.$metadata.httpStatusCode !== 200) throw new Error('Object unverified')
          return false
        } catch (error) {
          if (!(error instanceof S3ServiceException) || !['NotFound', 'NoSuchKey'].includes(error.name) ||
              error.$metadata.httpStatusCode !== 404) throw error
        }
        await confirmBucket()
        return true
      } finally { client.destroy() }
    } catch {
      throw new Error('Private R2 absence unverified')
    }
  }
}
