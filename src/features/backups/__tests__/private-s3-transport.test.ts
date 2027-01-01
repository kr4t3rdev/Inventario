// @vitest-environment node
import { createHash } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { createPrivateS3Transport, type PrivateS3ObjectClient } from '../storage/private-s3-transport'
import { writePrivateBackup } from '../storage/private-backup-writer'

const bucket = 'qa-private-bucket'
const key = 'app-backups/v1/global/qa-copy.age'
const sealed = Buffer.from('age-encryption.org/v1\nsynthetic-byte-fixture')
const plaintext = Buffer.from('synthetic document')

async function consume(stream: AsyncIterable<Uint8Array>) {
  const chunks: Uint8Array[] = []
  for await (const chunk of stream) chunks.push(chunk)
  return Buffer.concat(chunks)
}

function fixture() {
  const objects = new Map<string, Buffer>()
  const observed = { chunks: 0, closed: false }
  const client: PrivateS3ObjectClient = {
    putObject: vi.fn(async input => {
      if (input.IfNoneMatch !== '*') throw new Error('condition required')
      if (objects.has(input.Key)) throw new Error('412 PreconditionFailed')
      objects.set(input.Key, Buffer.from(input.Body))
      return {}
    }),
    getObject: vi.fn(async input => {
      const bytes = objects.get(input.Key)
      if (!bytes) throw new Error('missing')
      return { Body: (async function* () {
        try {
          observed.chunks++; yield bytes.subarray(0, 7)
          observed.chunks++; yield bytes.subarray(7)
        } finally { observed.closed = true }
      })() }
    }),
  }
  return { objects, observed, client, transport: createPrivateS3Transport(bucket, client) }
}

describe('private S3 transport (simulated S3 API, no R2 connection)', () => {
  it('uses one conditional PUT with private identifier and returns lazy byte readback', async () => {
    const { transport, client, observed } = fixture()
    await transport.putNew(key, sealed)
    expect(client.putObject).toHaveBeenCalledTimes(1)
    expect(client.putObject).toHaveBeenCalledWith({
      Bucket: bucket, Key: key, Body: sealed, ContentLength: sealed.length,
      ContentType: 'application/octet-stream', IfNoneMatch: '*',
    })
    const stream = await transport.readback(key)
    expect(client.getObject).toHaveBeenCalledWith({ Bucket: bucket, Key: key })
    expect(observed.chunks).toBe(0)
    expect(await consume(stream)).toEqual(sealed)
    expect(observed.chunks).toBe(2)
    expect(observed.closed).toBe(true)
  })

  it('accepts only global v2 keys for native archives', async () => {
    const { transport, objects } = fixture()
    const native = 'app-backups/v2/global/qa-copy.age'
    await transport.putNew(native, sealed)
    expect(await consume(await transport.readback(native))).toEqual(sealed)
    await expect(transport.putNew('app-backups/v2/tenant-documental/qa-copy.age', sealed)).rejects.toThrow()
    expect(objects.size).toBe(1)
  })

  it('conditional conflict never overwrites or retries without a condition', async () => {
    const { transport, client, objects } = fixture()
    const prior = Buffer.from('age-encryption.org/v1\nprevious')
    objects.set(key, prior)
    await expect(transport.putNew(key, sealed)).rejects.toThrow('Private S3 conditional put failed')
    expect(client.putObject).toHaveBeenCalledTimes(1)
    expect(objects.get(key)).toEqual(prior)
    expect(client.getObject).not.toHaveBeenCalled()
    vi.mocked(client.putObject).mockImplementationOnce(async input => { objects.set(input.Key, input.Body); throw new Error('response lost') })
    await expect(transport.putNew('app-backups/v1/global/qa-uncertain.age', sealed)).rejects.toThrow('Private S3 conditional put failed')
    expect(objects.get('app-backups/v1/global/qa-uncertain.age')).toEqual(sealed)
    expect(client.putObject).toHaveBeenCalledTimes(2)
  })

  it('rejects arbitrary keys, URLs and plaintext before invoking S3', async () => {
    const { transport, client } = fixture()
    expect(() => createPrivateS3Transport('https://not-a-bucket', client)).toThrow('Invalid private S3 bucket')
    await expect(transport.putNew('app-backups/v1/global/../bad.age', sealed)).rejects.toThrow('Invalid private S3 write')
    await expect(transport.putNew(key, plaintext)).rejects.toThrow('Invalid private S3 write')
    await expect(transport.readback('https://example.invalid/object')).rejects.toThrow('Invalid private S3 key')
    expect(client.putObject).not.toHaveBeenCalled()
    expect(client.getObject).not.toHaveBeenCalled()
  })

  it('rejects missing bodies, non-byte chunks and stream failures', async () => {
    const { transport, client } = fixture()
    vi.mocked(client.getObject).mockResolvedValueOnce({})
    await expect(transport.readback(key)).rejects.toThrow('Private S3 readback failed')
    vi.mocked(client.getObject).mockResolvedValueOnce({ Body: sealed })
    await expect(transport.readback(key)).rejects.toThrow('Private S3 readback failed')
    vi.mocked(client.getObject).mockResolvedValueOnce({ Body: (async function* () { yield 'not bytes' })() })
    await expect(consume(await transport.readback(key))).rejects.toThrow('Private S3 readback failed')
    vi.mocked(client.getObject).mockResolvedValueOnce({ Body: (async function* () { yield sealed; throw new Error('stream failure') })() })
    await expect(consume(await transport.readback(key))).rejects.toThrow('Private S3 readback failed')
  })

  it('closes the source stream if the consumer stops early', async () => {
    const { transport, observed } = fixture()
    await transport.putNew(key, sealed)
    for await (const chunk of await transport.readback(key)) {
      expect(chunk.length).toBe(7)
      break
    }
    expect(observed.chunks).toBe(1)
    expect(observed.closed).toBe(true)
  })

  it('integrates with writer evidence and preserves object if recording fails', async () => {
    const { transport, objects, client } = fixture()
    const record = vi.fn(async () => {})
    const ports = { ...transport, sealAge: async () => sealed, record }
    const input = { backupId: 'qa-copy', scope: { kind: 'global' } as const, payload: plaintext }
    const receipt = await writePrivateBackup(input, ports)
    expect(receipt.ciphertextSha256).toBe(createHash('sha256').update(sealed).digest('hex'))
    expect(record).toHaveBeenCalledWith(receipt)
    await expect(writePrivateBackup({ ...input, backupId: 'qa-orphan' }, {
      ...ports, record: async () => { throw new Error('record failed') },
    })).rejects.toThrow('evidence recording failed')
    expect(objects.get('app-backups/v1/global/qa-orphan.age')).toEqual(sealed)
    expect(objects.get(key)).toEqual(sealed)
    expect(client.putObject).toHaveBeenCalledTimes(2)
  })
})
