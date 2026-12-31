import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { findUnique, stat, createReadStream } = vi.hoisted(() => ({
  findUnique: vi.fn(), stat: vi.fn(), createReadStream: vi.fn(),
}))
vi.mock('@/lib/prisma', () => ({ prisma: { backupLog: { findUnique } } }))
vi.mock('fs', async (importOriginal) => ({ ...await importOriginal<typeof import('fs')>(), createReadStream }))
vi.mock('fs/promises', async (importOriginal) => ({ ...await importOriginal<typeof import('fs/promises')>(), stat }))
vi.mock('@/lib/auth-middleware', () => ({
  withAuthGet: (handler: (request: NextRequest, context: unknown, user: { role: string }) => Promise<Response>) =>
    (request: NextRequest, context: unknown) => handler(request, context, { role: 'admin' }),
}))

describe('GET backup download', () => {
  beforeEach(() => vi.clearAllMocks())

  it('rejects private receipts without touching the local filesystem', async () => {
    findUnique.mockResolvedValue({
      status: 'completed', fileName: 'private-log.age',
      privateObjectKey: 'backups/private/global/private-log.age',
    })
    const { GET } = await import('../route')
    const response = await GET(new NextRequest('http://localhost/api/backups/download?backupLogId=private-log'), {})
    expect(response.status).toBe(409)
    expect(findUnique).toHaveBeenCalledWith({
      where: { backupLogId: 'private-log' },
      select: { fileName: true, status: true, privateObjectKey: true },
    })
    expect(stat).not.toHaveBeenCalled()
    expect(createReadStream).not.toHaveBeenCalled()
  })

  it('blocks manual download in private mode before looking up a log', async () => {
    vi.stubEnv('BACKUP_STORAGE', 'private-r2')
    try {
      const { GET } = await import('../route')
      const response = await GET(new NextRequest('http://localhost/api/backups/download?backupLogId=legacy'), {})
      expect(response.status).toBe(409)
      expect(findUnique).not.toHaveBeenCalled()
      expect(stat).not.toHaveBeenCalled()
    } finally { vi.unstubAllEnvs() }
  })

  it('retains the legacy missing-file response', async () => {
    findUnique.mockResolvedValue({ status: 'completed', fileName: 'legacy.sql.gz', privateObjectKey: null })
    stat.mockRejectedValueOnce(new Error('synthetic missing file'))
    const { GET } = await import('../route')
    const response = await GET(new NextRequest('http://localhost/api/backups/download?backupLogId=legacy'), {})
    expect(response.status).toBe(404)
    expect(stat).toHaveBeenCalledOnce()
    expect(createReadStream).not.toHaveBeenCalled()
  })
})
