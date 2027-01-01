// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { HeadBucketCommand, HeadObjectCommand, S3ServiceException } from '@aws-sdk/client-s3'
import { createPrivateR2AbsenceProbe } from '../storage/private-r2-absence-probe'

const doubles = vi.hoisted(() => ({ construct: vi.fn(), send: vi.fn(), destroy: vi.fn() }))
vi.mock('@aws-sdk/client-s3', async importOriginal => ({
  ...await importOriginal<typeof import('@aws-sdk/client-s3')>(),
  S3Client: class {
    constructor(config: unknown) { doubles.construct(config) }
    send = doubles.send
    destroy = doubles.destroy
  },
}))

const config = {
  mode: 'private-r2' as const, accountId: '0'.repeat(32), bucket: 'qa-private-bucket',
  accessKeyId: 'synthetic-id', secretAccessKey: 'synthetic-key',
}
const key = 'app-backups/v1/global/qa-copy.age'
const ok = { $metadata: { httpStatusCode: 200 } }
const error = (name: string, status: number) =>
  new S3ServiceException({ name, $fault: 'client', $metadata: { httpStatusCode: status } })

describe('private R2 absence proof (SDK intercepted, no network)', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    doubles.send.mockRejectedValue(new Error('Unexpected command'))
  })

  it('proves absence only after bucket 200, exact object 404 and bucket 200', async () => {
    doubles.send.mockResolvedValueOnce(ok).mockRejectedValueOnce(error('NotFound', 404)).mockResolvedValueOnce(ok)
    await expect(createPrivateR2AbsenceProbe(config)(key)).resolves.toBe(true)
    expect(doubles.construct).toHaveBeenCalledWith({
      endpoint: 'https://' + config.accountId + '.r2.cloudflarestorage.com',
      region: 'auto', forcePathStyle: true, maxAttempts: 1, followRegionRedirects: false,
      credentials: { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey },
    })
    expect(doubles.send).toHaveBeenCalledTimes(3)
    const [first, second, third] = doubles.send.mock.calls
    expect(first[0]).toBeInstanceOf(HeadBucketCommand)
    expect(second[0]).toBeInstanceOf(HeadObjectCommand)
    expect(third[0]).toBeInstanceOf(HeadBucketCommand)
    expect(first[0].input).toEqual({ Bucket: config.bucket })
    expect(second[0].input).toEqual({ Bucket: config.bucket, Key: key })
    expect(third[0].input).toEqual({ Bucket: config.bucket })
    expect(first[1].abortSignal).toBeInstanceOf(AbortSignal)
    expect(second[1].abortSignal).toBe(first[1].abortSignal)
    expect(third[1].abortSignal).toBe(first[1].abortSignal)
    expect(doubles.destroy).toHaveBeenCalledOnce()
  })

  it('checks native global v2 with the same exact absence proof', async () => {
    const native = 'app-backups/v2/global/qa-copy.age'
    doubles.send.mockResolvedValueOnce(ok).mockRejectedValueOnce(error('NotFound', 404)).mockResolvedValueOnce(ok)
    await expect(createPrivateR2AbsenceProbe(config)(native)).resolves.toBe(true)
    expect(doubles.send.mock.calls[1][0].input).toEqual({ Bucket: config.bucket, Key: native })
  })

  it('holds a present object and closes without further requests', async () => {
    doubles.send.mockResolvedValueOnce(ok).mockResolvedValueOnce(ok)
    await expect(createPrivateR2AbsenceProbe(config)(key)).resolves.toBe(false)
    expect(doubles.send).toHaveBeenCalledTimes(2)
    expect(doubles.destroy).toHaveBeenCalledOnce()
  })

  it('holds any initial bucket failure, including 404', async () => {
    doubles.send.mockRejectedValueOnce(error('NotFound', 404))
    await expect(createPrivateR2AbsenceProbe(config)(key)).rejects.toThrow(/^Private R2 absence unverified$/)
    expect(doubles.send).toHaveBeenCalledTimes(1)
    expect(doubles.destroy).toHaveBeenCalledOnce()
  })

  it.each([
    error('NoSuchBucket', 404), error('Unknown', 404), error('NotFound', 403),
    error('AccessDenied', 403), error('ServiceUnavailable', 503),
    new Error('synthetic timeout'), Object.assign(new Error('NotFound'), { $metadata: { httpStatusCode: 404 } }),
  ])('holds an ambiguous object error (%s)', async failure => {
    doubles.send.mockResolvedValueOnce(ok).mockRejectedValueOnce(failure)
    await expect(createPrivateR2AbsenceProbe(config)(key)).rejects.toThrow(/^Private R2 absence unverified$/)
    expect(doubles.send).toHaveBeenCalledTimes(2)
    expect(doubles.destroy).toHaveBeenCalledOnce()
  })

  it('holds if the bucket disappears after the missing-object response', async () => {
    doubles.send.mockResolvedValueOnce(ok).mockRejectedValueOnce(error('NoSuchKey', 404))
      .mockRejectedValueOnce(error('NoSuchBucket', 404))
    await expect(createPrivateR2AbsenceProbe(config)(key)).rejects.toThrow(/^Private R2 absence unverified$/)
    expect(doubles.send).toHaveBeenCalledTimes(3)
    expect(doubles.destroy).toHaveBeenCalledOnce()
  })

  it.each(['other/qa-copy.age', 'app-backups/v1/tenant-documental/qa-copy.age', key + '\n'])(
    'rejects non-exact global keys before constructing a client', async invalidKey => {
      await expect(createPrivateR2AbsenceProbe(config)(invalidKey)).rejects.toThrow()
      expect(doubles.construct).not.toHaveBeenCalled()
    },
  )

  it.each([{ mode: 'localfs' }, { accountId: 'qa.invalid/path' }, { bucket: 'qa/private' },
    { accessKeyId: '' }, { secretAccessKey: 'secret\n' }, { endpoint: 'https://qa.invalid' }])(
    'rejects invalid explicit configuration before client construction', patch => {
      expect(() => createPrivateR2AbsenceProbe({ ...config, ...patch } as never)).toThrow()
      expect(doubles.construct).not.toHaveBeenCalled()
    },
  )

  it('recognizes a real SDK HEAD 404 response, with only HEAD requests', async () => {
    const real = await vi.importActual<typeof import('@aws-sdk/client-s3')>('@aws-sdk/client-s3')
    const requests: Array<{ method: string; path: string }> = []
    const client = new real.S3Client({
      ...{ endpoint: 'https://qa.invalid', region: 'auto', forcePathStyle: true, maxAttempts: 1 },
      credentials: { accessKeyId: 'synthetic-id', secretAccessKey: 'synthetic-key' },
      requestHandler: {
        async handle(request) {
          requests.push({ method: request.method, path: request.path })
          return { response: { statusCode: requests.length === 2 ? 404 : 200, headers: {} } }
        },
      },
    })
    doubles.send.mockImplementation((command, options) => client.send(command, options))
    try {
      await expect(createPrivateR2AbsenceProbe(config)(key)).resolves.toBe(true)
      expect(requests).toEqual([
        { method: 'HEAD', path: '/' + config.bucket + '/' },
        { method: 'HEAD', path: '/' + config.bucket + '/' + key },
        { method: 'HEAD', path: '/' + config.bucket + '/' },
      ])
    } finally { client.destroy() }
  })
})
