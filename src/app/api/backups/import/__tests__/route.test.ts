import { expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { storage, create } = vi.hoisted(() => ({ storage: vi.fn(), create: vi.fn() }))
vi.mock('@/lib/prisma', () => ({ prisma: { backupLog: { create } } }))
vi.mock('@/features/backups/storage', () => ({ createStorage: storage }))
vi.mock('@/features/backups/backup-engine', () => ({ validateBackupFile: vi.fn() }))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('@/lib/auth-middleware', () => ({
  withAuthPost: (handler: (request: NextRequest, context: unknown, user: { role: string }) => Promise<Response>) =>
    (request: NextRequest, context: unknown) => handler(request, context, { role: 'admin' }),
}))

it('blocks legacy multipart import in private mode before reading the body', async () => {
  vi.stubEnv('BACKUP_STORAGE', 'private-r2')
  try {
    const request = new NextRequest('http://localhost/api/backups/import', { method: 'POST' })
    const formData = vi.spyOn(request, 'formData')
    const { POST } = await import('../route')
    const response = await POST(request, {})
    expect(response.status).toBe(409)
    expect(formData).not.toHaveBeenCalled()
    expect(storage).not.toHaveBeenCalled()
    expect(create).not.toHaveBeenCalled()
  } finally { vi.unstubAllEnvs() }
})
