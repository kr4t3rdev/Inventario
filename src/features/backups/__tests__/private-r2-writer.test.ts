// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3'
import { createPrivateR2Writer, type PrivateR2Config } from '../storage/private-r2-writer'
import { writePrivateBackup, type PrivateBackupWriterPorts } from '../storage/private-backup-writer'

const doubles = vi.hoisted(() => ({
  construct: vi.fn(), send: vi.fn(), destroy: vi.fn(), seal: vi.fn(),
}))

vi.mock('@aws-sdk/client-s3', async importOriginal => ({
  ...await importOriginal<typeof import('@aws-sdk/client-s3')>(),
  S3Client: class {
    constructor(config: unknown) { doubles.construct(config) }
    send = doubles.send
    destroy = doubles.destroy
  },
}))
vi.mock('../storage/age-sealer', async importOriginal => {
  const real = await importOriginal<typeof import('../storage/age-sealer')>()
  return {
    createAgeSealer(recipient: string) {
      real.createAgeSealer(recipient) // actual recipient validation, no child process
      return doubles.seal
    },
  }
})

const fixture: PrivateR2Config = {
  mode: 'private-r2', accountId: '0'.repeat(32), bucket: 'qa-private-bucket',
  ageRecipient: 'age1' + 'q'.repeat(58), accessKeyId: 'synthetic-id',
  secretAccessKey: 'synthetic-key',
}
const key = 'app-backups/v1/global/qa-copy.age'
const sealed = Buffer.from('age-encryption.org/v1\nsynthetic-byte-fixture')
const record = vi.fn<PrivateBackupWriterPorts['record']>()

describe('explicit private R2 writer factory (SDK intercepted, no network)', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    record.mockResolvedValue(undefined)
    doubles.seal.mockResolvedValue(sealed)
    doubles.send.mockRejectedValue(new Error('Unexpected command'))
  })

  it('uses only explicit HTTPS destination and credentials, with conditional writer and readback', async () => {
    doubles.send.mockResolvedValueOnce({ $metadata: {} })
      .mockResolvedValueOnce({ Body: (async function* () { yield sealed })() })
    const writer = createPrivateR2Writer(fixture, record)
    try {
      expect(doubles.construct).toHaveBeenCalledOnce()
      expect(doubles.construct).toHaveBeenCalledWith({
        endpoint: 'https://' + fixture.accountId + '.r2.cloudflarestorage.com',
        region: 'auto', forcePathStyle: true, maxAttempts: 1, followRegionRedirects: false,
        requestChecksumCalculation: 'WHEN_REQUIRED',
        credentials: { accessKeyId: fixture.accessKeyId, secretAccessKey: fixture.secretAccessKey },
      })
      expect(Object.keys(writer.ports).sort()).toEqual(['putNew', 'readback', 'record', 'sealAge'])
      expect(Object.keys(writer).sort()).toEqual(['close', 'ports'])
      const receipt = await writePrivateBackup({
        backupId: 'qa-copy', scope: { kind: 'global' }, payload: Buffer.from('synthetic'),
      }, writer.ports)
      expect(doubles.send).toHaveBeenCalledTimes(2)
      expect(doubles.send.mock.calls[0][0]).toBeInstanceOf(PutObjectCommand)
      expect(doubles.send.mock.calls[0][0].input).toMatchObject({
        Bucket: fixture.bucket, Key: key, IfNoneMatch: '*', Body: sealed,
      })
      expect(doubles.send.mock.calls[1][0]).toBeInstanceOf(GetObjectCommand)
      expect(doubles.send.mock.calls[1][0].input).toEqual({ Bucket: fixture.bucket, Key: key })
      expect(receipt).toMatchObject({ objectKey: key, evidence: 'readback_ok' })
      expect(record).toHaveBeenCalledOnce()
      expect(record).toHaveBeenCalledWith(receipt)
    } finally { writer.close() }
    expect(doubles.destroy).toHaveBeenCalledOnce()
  })

  it('serializes a conditional PUT without unsupported automatic checksum headers', async () => {
    const real = await vi.importActual<typeof import('@aws-sdk/client-s3')>('@aws-sdk/client-s3')
    const writer = createPrivateR2Writer(fixture, record)
    const config = doubles.construct.mock.calls[0][0] as import('@aws-sdk/client-s3').S3ClientConfig
    const headers: Record<string, string>[] = []
    const client = new real.S3Client({
      ...config, endpoint: 'https://qa.invalid',
      requestHandler: {
        async handle(request) {
          headers.push(request.headers)
          return { response: { statusCode: 200, headers: {}, body: Buffer.alloc(0) } }
        },
      },
    })
    try {
      await client.send(new real.PutObjectCommand({
        Bucket: fixture.bucket, Key: key, Body: sealed, ContentLength: sealed.length,
        ContentType: 'application/octet-stream', IfNoneMatch: '*',
      }))
      expect(headers).toHaveLength(1)
      expect(headers[0]['if-none-match']).toBe('*')
      expect(Object.keys(headers[0]).filter(name => name.includes('checksum'))).toEqual([])
    } finally {
      client.destroy()
      writer.close()
    }
  })

  it.each([
    { mode: 'localfs' }, { endpoint: 'http://qa.invalid' }, { endpoint: 'https://qa.invalid' },
    { accountId: 'qa.invalid/path' }, { accountId: '0'.repeat(31) }, { accountId: '0'.repeat(32) + '\n' },
    { bucket: 'https://qa.invalid' }, { bucket: 'qa/private' }, { bucket: 'qa-private\n' },
    { ageRecipient: '' }, { ageRecipient: fixture.ageRecipient + '\n' },
    { accessKeyId: '' }, { secretAccessKey: 'unsafe\n' }, { allowPublic: true },
  ])('rejects invalid configuration before constructing a client', patch => {
    expect(() => createPrivateR2Writer({ ...fixture, ...patch } as never, record)).toThrow()
    expect(doubles.construct).not.toHaveBeenCalled()
    expect(doubles.send).not.toHaveBeenCalled()
  })

  it('rejects inherited configuration and unknown fields', () => {
    const inherited = Object.create(fixture)
    expect(() => createPrivateR2Writer(inherited, record)).toThrow()
    expect(doubles.construct).not.toHaveBeenCalled()
  })

  it('requires evidence recorder before construction', () => {
    expect(() => createPrivateR2Writer(fixture, undefined as never)).toThrow()
    expect(doubles.construct).not.toHaveBeenCalled()
  })

  it('sanitizes initialization failure without revealing configuration', () => {
    doubles.construct.mockImplementationOnce(() => { throw new Error(fixture.secretAccessKey) })
    expect(() => createPrivateR2Writer(fixture, record)).toThrow(/^Private R2 writer initialization failed$/)
    expect(doubles.send).not.toHaveBeenCalled()
  })

  it('preserves conditional failure semantics without retry or recording', async () => {
    doubles.send.mockRejectedValueOnce(new Error('synthetic conflict'))
    const writer = createPrivateR2Writer(fixture, record)
    try {
      await expect(writePrivateBackup({
        backupId: 'qa-copy', scope: { kind: 'global' }, payload: Buffer.from('synthetic'),
      }, writer.ports)).rejects.toThrow('Private backup upload failed')
      expect(doubles.send).toHaveBeenCalledOnce()
      expect(record).not.toHaveBeenCalled()
    } finally { writer.close() }
  })
})
