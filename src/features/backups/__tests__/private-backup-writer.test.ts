// @vitest-environment node
import { createHash } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { writePrivateBackup, type PrivateBackupScope, type PrivateBackupWriterPorts } from '../storage/private-backup-writer'

const payload = Buffer.from('synthetic backup document')
const sealed = Buffer.from('age-encryption.org/v1\nsynthetic-sealed-fixture')
const tenantScope = { kind: 'tenant-documental', tenantId: 'qa-tenant-a' } as const
const key = 'app-backups/v1/tenant-documental/qa-copy.age'
const input = { backupId: 'qa-copy', scope: tenantScope, payload }

function fixture() {
  const objects = new Map<string, Buffer>()
  const calls: string[] = []
  const ports: PrivateBackupWriterPorts = {
    sealAge: vi.fn(async () => { calls.push('seal'); return Buffer.from(sealed) }),
    putNew: vi.fn(async (k, bytes) => {
      calls.push('put')
      if (objects.has(k)) throw new Error('already exists')
      objects.set(k, Buffer.from(bytes))
    }),
    readback: vi.fn(async function (k) {
      calls.push('read')
      const bytes = objects.get(k)
      if (!bytes) throw new Error('missing')
      return (async function* () { yield bytes.subarray(0, 9); yield bytes.subarray(9) })()
    }),
    record: vi.fn(async () => { calls.push('record') }),
  }
  return { objects, calls, ports }
}

describe('private backup write contract (simulated provider, not R2/age certification)', () => {
  it('seals first, reads matching encrypted bytes, then records only private evidence', async () => {
    const { objects, calls, ports } = fixture()
    const receipt = await writePrivateBackup(input, ports)
    expect(calls).toEqual(['seal', 'put', 'read', 'record'])
    expect(ports.sealAge).toHaveBeenCalledWith(payload)
    expect(ports.putNew).toHaveBeenCalledWith(key, sealed)
    expect(objects.get(key)).toEqual(sealed)
    expect(objects.get(key)).not.toEqual(payload)
    expect(receipt).toEqual({ objectKey: key, scope: tenantScope, format: 'age-v1', evidence: 'readback_ok',
      ciphertextBytes: sealed.length, ciphertextSha256: createHash('sha256').update(sealed).digest('hex') })
    expect(ports.record).toHaveBeenCalledTimes(1)
    expect(ports.record).toHaveBeenCalledWith(receipt)
    expect(receipt.objectKey).not.toContain(tenantScope.tenantId)
  })

  it.each([{ kind: 'global' }, { kind: 'visual-config' }] as PrivateBackupScope[])('keeps $kind separate', async scope => {
    const { ports } = fixture()
    const receipt = await writePrivateBackup({ ...input, scope }, ports)
    expect(receipt.objectKey).toBe(`app-backups/v1/${scope.kind}/qa-copy.age`)
    expect(receipt.scope).toEqual(scope)
  })

  it('separates native global dumps and rejects format/scope mismatches before sealing', async () => {
    const { ports } = fixture()
    const native = { ...input, scope: { kind: 'global' } as const, payload: Buffer.from('PGDMPfixture'), payloadFormat: 'pgdump' as const }
    const receipt = await writePrivateBackup(native, ports)
    expect(receipt).toMatchObject({ objectKey: 'app-backups/v2/global/qa-copy.age', format: 'age-pgdump-v1' })
    expect(ports.sealAge).toHaveBeenCalledWith(native.payload)
    await expect(writePrivateBackup({ ...native, payload }, ports)).rejects.toThrow('Invalid private backup input')
    await expect(writePrivateBackup({ ...native, scope: tenantScope }, ports)).rejects.toThrow('Invalid private backup input')
    expect(ports.putNew).toHaveBeenCalledTimes(1)
  })

  it('rejects invalid identifiers before sealing or writing', async () => {
    const { ports } = fixture()
    await expect(writePrivateBackup({ ...input, backupId: '../bad' }, ports)).rejects.toThrow('Invalid private backup input')
    await expect(writePrivateBackup({ ...input, scope: { kind: 'tenant-documental', tenantId: '' } }, ports)).rejects.toThrow('Invalid private backup input')
    expect(ports.sealAge).not.toHaveBeenCalled()
    expect(ports.putNew).not.toHaveBeenCalled()
  })

  it('never writes plaintext or a failed seal', async () => {
    const { ports, objects } = fixture()
    vi.mocked(ports.sealAge).mockResolvedValueOnce(payload).mockRejectedValueOnce(new Error('provider failure'))
    await expect(writePrivateBackup(input, ports)).rejects.toThrow('Invalid sealed backup format')
    await expect(writePrivateBackup(input, ports)).rejects.toThrow('Private backup sealing failed')
    expect(ports.putNew).not.toHaveBeenCalled()
    expect(ports.record).not.toHaveBeenCalled()
    expect(objects.size).toBe(0)
  })

  it('never overwrites the prior object or records a failed upload', async () => {
    const { ports, objects } = fixture()
    const prior = Buffer.from('prior object')
    objects.set(key, prior)
    await expect(writePrivateBackup(input, ports)).rejects.toThrow('Private backup upload failed')
    expect(objects.get(key)).toEqual(prior)
    expect(ports.readback).not.toHaveBeenCalled()
    expect(ports.record).not.toHaveBeenCalled()
    const uncertain = fixture()
    vi.mocked(uncertain.ports.putNew).mockImplementation(async (k, bytes) => { uncertain.objects.set(k, bytes); throw new Error('response lost') })
    await expect(writePrivateBackup(input, uncertain.ports)).rejects.toThrow('Private backup upload failed')
    expect(uncertain.objects.get(key)).toEqual(sealed)
    expect(uncertain.ports.record).not.toHaveBeenCalled()
  })

  it.each([Buffer.from(sealed.map(v => v ^ 1)), sealed.subarray(0, 5)])('keeps uploaded object on mismatched readback', async bytes => {
    const { ports, objects } = fixture()
    vi.mocked(ports.readback).mockResolvedValue((async function* () { yield bytes })())
    await expect(writePrivateBackup(input, ports)).rejects.toThrow('Private backup readback mismatch')
    expect(objects.get(key)).toEqual(sealed)
    expect(ports.record).not.toHaveBeenCalled()
  })

  it('keeps uploaded object when readback or evidence recording fails', async () => {
    const first = fixture()
    vi.mocked(first.ports.readback).mockRejectedValue(new Error('read unavailable'))
    await expect(writePrivateBackup(input, first.ports)).rejects.toThrow('Private backup readback failed')
    expect(first.objects.get(key)).toEqual(sealed)
    expect(first.ports.record).not.toHaveBeenCalled()
    const second = fixture()
    vi.mocked(second.ports.record).mockImplementation(async () => { second.calls.push('record'); throw new Error('record unavailable') })
    await expect(writePrivateBackup(input, second.ports)).rejects.toThrow('Private backup evidence recording failed')
    expect(second.objects.get(key)).toEqual(sealed)
    expect(second.calls).toEqual(['seal', 'put', 'read', 'record'])
  })
})
