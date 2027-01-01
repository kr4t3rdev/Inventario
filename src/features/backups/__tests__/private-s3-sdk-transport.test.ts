// @vitest-environment node
import { Readable } from 'node:stream'
import { GetObjectCommand, PutObjectCommand, S3Client, S3ServiceException } from '@aws-sdk/client-s3'
import { describe, expect, it, vi } from 'vitest'
import { createPrivateS3SdkTransport } from '../storage/private-s3-sdk-transport'

const bucket = 'qa-private-bucket'
const key = 'app-backups/v1/global/qa-copy.age'
const sealed = Buffer.from('age-encryption.org/v1\nsynthetic-byte-fixture')

describe('official S3 SDK command adapter (send intercepted, no network)', () => {
  it('forwards conditional write and preserves streaming readback', async () => {
    const client = new S3Client({
      region: 'auto', endpoint: 'https://qa.invalid',
      credentials: { accessKeyId: 'synthetic', secretAccessKey: 'synthetic' },
      maxAttempts: 1,
    })
    const body = Readable.from([sealed.subarray(0, 7), sealed.subarray(7)])
    const send = vi.spyOn(client, 'send')
      .mockRejectedValue(new Error('Unexpected command'))
      .mockResolvedValueOnce({ $metadata: {} })
      .mockResolvedValueOnce({ $metadata: {}, Body: body })
    try {
      const transport = createPrivateS3SdkTransport(bucket, client)
      await transport.putNew(key, sealed)
      const chunks: Uint8Array[] = []
      for await (const chunk of await transport.readback(key)) chunks.push(chunk)
      expect(Buffer.concat(chunks)).toEqual(sealed)
      expect(send).toHaveBeenCalledTimes(2)
      const put = send.mock.calls[0][0]
      const get = send.mock.calls[1][0]
      expect(put).toBeInstanceOf(PutObjectCommand)
      expect(put.input).toEqual({
        Bucket: bucket, Key: key, Body: sealed, ContentLength: sealed.length,
        ContentType: 'application/octet-stream', IfNoneMatch: '*',
      })
      expect(get).toBeInstanceOf(GetObjectCommand)
      expect(get.input).toEqual({ Bucket: bucket, Key: key })
    } finally {
      client.destroy()
    }
  })

  it.each([[412, 1, 'conflict'], [400, 1, 'provider_400'], [403, 1, 'provider_403'],
    [503, 1, 'ambiguous_put'], [403, 2, 'ambiguous_put']] as const)(
    'classifies PUT status %s with %s attempt(s) conservatively', async (status, attempts, reason) => {
      const client = new S3Client({ region: 'auto' })
      const send = vi.spyOn(client, 'send').mockRejectedValue(new S3ServiceException({
        name: 'Synthetic', $fault: 'client', $metadata: { httpStatusCode: status, attempts },
        message: 'synthetic-secret',
      }))
      try {
        await expect(createPrivateS3SdkTransport(bucket, client).putNew(key, sealed))
          .rejects.toMatchObject({ phase: 'put', reason, message: 'Private S3 conditional put failed' })
        expect(send).toHaveBeenCalledOnce()
      } finally { client.destroy() }
    },
  )

  it('never falls back to unconditional PUT after SDK rejection', async () => {
    const client = new S3Client({
      region: 'auto', endpoint: 'https://qa.invalid',
      credentials: { accessKeyId: 'synthetic', secretAccessKey: 'synthetic' },
      maxAttempts: 1,
    })
    const send = vi.spyOn(client, 'send').mockRejectedValue(new Error('412'))
    try {
      const transport = createPrivateS3SdkTransport(bucket, client)
      await expect(transport.putNew(key, sealed)).rejects.toThrow('Private S3 conditional put failed')
      expect(send).toHaveBeenCalledTimes(1)
      expect(send.mock.calls[0][0]).toBeInstanceOf(PutObjectCommand)
    } finally {
      client.destroy()
    }
  })
})
