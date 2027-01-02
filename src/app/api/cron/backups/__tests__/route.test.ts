import { PrivateBackupDiagnosticError } from '@/features/backups/storage/private-backup-writer'
import { NextRequest } from 'next/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const {
  backupEngineRun,
  backupEngineCtor,
  createPrivateR2Writer, createPrivateReceiptRecorder, privateClose, privateRecord, privatePorts,
  claimPrivatePlan, completePrivatePlan,
  calculateNextRun,
  resolveTenantContext,
  findBackupCreator,
} = vi.hoisted(() => ({
  backupEngineRun: vi.fn(),
  backupEngineCtor: vi.fn(),
  createPrivateR2Writer: vi.fn(), createPrivateReceiptRecorder: vi.fn(), privateClose: vi.fn(),
  claimPrivatePlan: vi.fn(), completePrivatePlan: vi.fn(),
  privateRecord: vi.fn(), privatePorts: { sealAge: vi.fn(), putNew: vi.fn(), readback: vi.fn(), record: vi.fn() },
  calculateNextRun: vi.fn(() => new Date('2026-08-09T00:00:00.000Z')),
  resolveTenantContext: vi.fn(),
  findBackupCreator: vi.fn<(args: import('@/generated/prisma/client').Prisma.UserFindUniqueArgs) => Promise<{ role: 'regularUser' | 'admin'; isActive: boolean } | null>>(),
}))
vi.mock('@/lib/auth-middleware', () => ({ resolveTenantContext }))

vi.mock('@/lib/prisma', () => ({
  prisma: {
    backupPlan: {
      findMany: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
    backupLog: {
      create: vi.fn(),
      findMany: vi.fn(),
      updateMany: vi.fn(),
    },
    user: { findUnique: findBackupCreator },
    tenant: { findUnique: vi.fn() },
  },
}))

vi.mock('@/lib/db/platform-prisma', async () => {
  const { prisma } = await import('@/lib/prisma')
  return { prismaPlatform: prisma, default: prisma }
})

vi.mock('@/features/backups/backup-engine', () => ({
  BackupEngine: class {
    constructor(options: unknown) {
      backupEngineCtor(options)
    }

    run = backupEngineRun
  },
}))

vi.mock('@/features/backups/storage', () => ({
  createStorage: vi.fn(() => ({ kind: 'mock-storage' })),
}))

vi.mock('@/features/backups/storage/private-r2-writer', () => ({ createPrivateR2Writer }))
vi.mock('@/features/backups/storage/pg-dump-global', () => ({ dumpGlobalPostgres: vi.fn() }))
vi.mock('@/features/backups/storage/private-receipt-recorder', () => ({ createPrivateReceiptRecorder }))
vi.mock('@/features/backups/storage/private-plan-claim', () => ({ claimPrivatePlan, completePrivatePlan }))

vi.mock('@/features/backups/prune', () => ({
  pruneBackups: vi.fn(),
}))

vi.mock('@/features/backups/cron-utils', () => ({
  calculateNextRun,
}))

import { prisma } from '@/lib/prisma'
import { pruneBackups } from '@/features/backups/prune'
import { createStorage } from '@/features/backups/storage'
import { dumpGlobalPostgres } from '@/features/backups/storage/pg-dump-global'
import { GET } from '../route'

describe('backup cron route', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubEnv('CRON_SECRET', 'test-cron-secret')
    vi.stubEnv('BACKUP_STORAGE', 'localfs')
    createPrivateR2Writer.mockReturnValue({ ports: privatePorts, close: privateClose })
    createPrivateReceiptRecorder.mockReturnValue(privateRecord)
    claimPrivatePlan.mockResolvedValue(true)
    completePrivatePlan.mockResolvedValue(undefined)
    backupEngineRun.mockResolvedValue(undefined)
    vi.mocked(prisma.backupPlan.findMany).mockResolvedValue([] as never)
    vi.mocked(prisma.backupLog.create).mockResolvedValue({
      backupLogId: 'log-1',
    } as never)
    vi.mocked(prisma.backupPlan.update).mockResolvedValue({} as never)
    vi.mocked(prisma.backupPlan.updateMany).mockResolvedValue({ count: 1 } as never)
    vi.mocked(prisma.user.findUnique).mockResolvedValue({ role: 'admin', isActive: true } as never)
    vi.mocked(prisma.tenant.findUnique).mockResolvedValue({ tenantId: 'tenant-1' } as never)
    resolveTenantContext.mockResolvedValue(null)
    vi.mocked(pruneBackups).mockResolvedValue({ pruned: 0, failed: 0 })
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('fails closed when CRON_SECRET is not configured', async () => {
    vi.stubEnv('CRON_SECRET', '')

    const response = await GET(new NextRequest('http://localhost/api/cron/backups'))

    expect(response.status).toBe(500)
    expect(prisma.backupPlan.findMany).not.toHaveBeenCalled()
  })

  it('rejects a request without a cron secret', async () => {
    const response = await GET(new NextRequest('http://localhost/api/cron/backups'))

    expect(response.status).toBe(401)
    expect(prisma.backupPlan.findMany).not.toHaveBeenCalled()
  })

  it('rejects an invalid cron secret', async () => {
    const response = await GET(new NextRequest(
      'http://localhost/api/cron/backups',
      { headers: { authorization: 'Bearer wrong-secret' } },
    ))

    expect(response.status).toBe(401)
    expect(prisma.backupPlan.findMany).not.toHaveBeenCalled()
  })

  it('processes a due plan with a valid cron secret', async () => {
    vi.mocked(prisma.backupPlan.findMany).mockResolvedValue([
      {
        backupPlanId: 'plan-1',
        type: 'full',
        tenantId: null,
        schedule: 'hourly',
        retention: 30,
        createdBy: 'admin-1',
      },
    ] as never)

    const response = await GET(new NextRequest(
      'http://localhost/api/cron/backups',
      { headers: { authorization: 'Bearer test-cron-secret' } },
    ))
    const data = await response.json()

    expect(response.status).toBe(200)
    expect(data).toMatchObject({ executed: 1, failed: 0 })
    expect(createStorage).toHaveBeenCalledTimes(1)
    expect(prisma.backupLog.create).toHaveBeenCalledTimes(1)
    expect(prisma.backupLog.create).toHaveBeenCalledWith({
      data: {
        originPlanId: 'plan-1',
        type: 'full',
        tenantId: undefined,
        status: 'running',
        createdBy: 'admin-1',
      },
      select: { backupLogId: true },
    })
    expect(backupEngineCtor).toHaveBeenCalledTimes(1)
    expect(backupEngineRun).toHaveBeenCalledWith(
      { type: 'full', tenantId: undefined },
      'log-1',
      undefined,
      'admin-1',
    )
    expect(prisma.backupPlan.updateMany).toHaveBeenCalledWith({
      where: {
        backupPlanId: 'plan-1', type: 'full', tenantId: null,
        createdBy: 'admin-1', enabled: true, privateClaimId: null,
      },
      data: {
        lastRunAt: expect.any(Date),
        nextRunAt: expect.any(Date),
      },
    })
    expect(calculateNextRun).toHaveBeenCalledWith('hourly')
    expect(data.retention).toEqual({ status: 'hold', reason: 'verification-required', plans: 1 })
    expect(pruneBackups).not.toHaveBeenCalled()
    expect(prisma.backupLog.findMany).not.toHaveBeenCalled()
    expect(prisma.backupLog.updateMany).not.toHaveBeenCalled()
  })

  function privatePlan(type: 'full' | 'tenant' | 'config' = 'full') {
    vi.stubEnv('BACKUP_STORAGE', 'private-r2')
    vi.stubEnv('BACKUP_R2_ACCOUNT_ID', 'synthetic-account')
    vi.stubEnv('BACKUP_R2_BUCKET', 'synthetic-bucket')
    vi.stubEnv('BACKUP_AGE_RECIPIENT', 'synthetic-recipient')
    vi.stubEnv('BACKUP_R2_ACCESS_KEY_ID', 'synthetic-access')
    vi.stubEnv('BACKUP_R2_SECRET_ACCESS_KEY', 'synthetic-secret')
    vi.mocked(prisma.backupPlan.findMany).mockResolvedValue([{
      backupPlanId: 'plan-1', type, tenantId: type === 'tenant' ? 'tenant-1' : null,
      schedule: 'weekly', retention: 30, createdBy: 'admin-1', nextRunAt: null, privateClaimId: null,
    }] as never)
    return new NextRequest('http://localhost/api/cron/backups', {
      headers: { authorization: 'Bearer test-cron-secret' },
    })
  }

  it('wires the authorized full private plan to its durable recorder and closes the writer', async () => {
    const request = privatePlan()
    vi.mocked(prisma.backupLog.create).mockImplementation(async ({ data }) => ({ backupLogId: data.backupLogId }) as never)
    const response = await GET(request)
    expect(await response.json()).toMatchObject({ executed: 1, failed: 0, retention: { status: 'hold' } })
    const id = vi.mocked(prisma.backupLog.create).mock.calls[0][0].data.backupLogId
    expect(id).toMatch(/^[0-9a-f-]{36}$/)
    expect(createPrivateReceiptRecorder).toHaveBeenCalledWith(prisma, id, 'plan-1')
    expect(createPrivateR2Writer).toHaveBeenCalledWith({
      mode: 'private-r2', accountId: 'synthetic-account', bucket: 'synthetic-bucket',
      ageRecipient: 'synthetic-recipient', accessKeyId: 'synthetic-access', secretAccessKey: 'synthetic-secret',
    }, privateRecord)
    expect(createPrivateR2Writer.mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(prisma.backupLog.create).mock.invocationCallOrder[0])
    expect(backupEngineCtor).toHaveBeenCalledWith({ prisma, privateWriter: privatePorts, nativeDump: expect.any(Function) })
    vi.stubEnv('DATABASE_URL', 'postgresql://qa:qa@localhost/native_test')
    const signal = new AbortController().signal
    await backupEngineCtor.mock.calls[0][0].nativeDump(signal)
    expect(dumpGlobalPostgres).toHaveBeenCalledWith('postgresql://qa:qa@localhost/native_test', signal)
    expect(backupEngineRun).toHaveBeenCalledWith({ type: 'full', tenantId: undefined }, id, undefined, 'admin-1')
    expect(claimPrivatePlan).toHaveBeenCalledWith(prisma, expect.objectContaining({ backupPlanId: 'plan-1' }), id, expect.any(Date))
    expect(completePrivatePlan).toHaveBeenCalledWith(prisma, expect.objectContaining({ backupPlanId: 'plan-1' }), id, expect.any(Date), expect.any(Date))
    expect(prisma.backupPlan.updateMany).not.toHaveBeenCalled()
    expect(privateClose).toHaveBeenCalledOnce()
    expect(createStorage).not.toHaveBeenCalled()
    expect(pruneBackups).not.toHaveBeenCalled()
  })

  it.each(['tenant', 'config'] as const)('rejects private %s plans before creating a log', async type => {
    const response = await GET(privatePlan(type))
    expect(await response.json()).toMatchObject({ executed: 0, failed: 1 })
    expect(createPrivateR2Writer).not.toHaveBeenCalled()
    expect(prisma.backupLog.create).not.toHaveBeenCalled()
    expect(createStorage).not.toHaveBeenCalled()
  })

  it('fails closed on private configuration errors without leaking the original error', async () => {
    const request = privatePlan()
    createPrivateR2Writer.mockImplementationOnce(() => { throw new Error('synthetic-secret') })
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      const data = await (await GET(request)).json()
      expect(data).toMatchObject({ executed: 0, failed: 1, errors: [{ error: 'Private backup failed' }] })
      expect(JSON.stringify(data)).not.toContain('synthetic-secret')
      expect(JSON.stringify(log.mock.calls)).not.toContain('synthetic-secret')
      expect(prisma.backupLog.create).not.toHaveBeenCalled()
      expect(createStorage).not.toHaveBeenCalled()
    } finally { log.mockRestore() }
  })

  it('logs only fixed phase/reason for the private failure and keeps the response generic', async () => {
    const request = privatePlan()
    backupEngineRun.mockRejectedValueOnce(new PrivateBackupDiagnosticError('Private backup failed', 'put', 'provider_403'))
    vi.mocked(prisma.backupLog.updateMany).mockResolvedValueOnce({ count: 1 } as never)
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      const response = await GET(request)
      expect(await response.json()).toMatchObject({ executed: 0, failed: 1, errors: [{ error: 'Private backup held for reconciliation' }] })
      expect(log).toHaveBeenCalledWith('[cron/backups] Private backup diagnostic:', expect.objectContaining({
        attemptId: expect.stringMatching(/^[0-9a-f-]{36}$/), phase: 'put', reason: 'provider_403',
      }))
      expect(completePrivatePlan).not.toHaveBeenCalled()
    } finally { log.mockRestore() }
  })

  it('preserves a completed receipt on a private engine error and closes the writer', async () => {
    const request = privatePlan()
    backupEngineRun.mockRejectedValueOnce(new Error('synthetic lost reply'))
    vi.mocked(prisma.backupLog.updateMany).mockResolvedValueOnce({ count: 0 } as never)
    const data = await (await GET(request)).json()
    expect(data).toMatchObject({ executed: 0, failed: 1, retention: { status: 'hold' },
      errors: [{ error: 'Private backup held for reconciliation' }],
    })
    expect(prisma.backupLog.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { backupLogId: 'log-1', status: 'running' },
    }))
    expect(privateClose).toHaveBeenCalledOnce()
    expect(createStorage).not.toHaveBeenCalled()
    expect(prisma.backupPlan.updateMany).not.toHaveBeenCalled()
    expect(completePrivatePlan).not.toHaveBeenCalled()
  })

  it('does not start an export when a concurrent execution claims the due plan', async () => {
    const request = privatePlan()
    claimPrivatePlan.mockResolvedValueOnce(false)
    const data = await (await GET(request)).json()
    expect(data).toMatchObject({ executed: 0, failed: 1, errors: [{ error: 'Private backup held or no longer due' }] })
    expect(prisma.backupLog.create).not.toHaveBeenCalled()
    expect(backupEngineCtor).not.toHaveBeenCalled()
    expect(completePrivatePlan).not.toHaveBeenCalled()
    expect(privateClose).toHaveBeenCalledOnce()
    expect(createStorage).not.toHaveBeenCalled()
  })

  it.each(['private-r2', 'localfs'])('shows HOLD for an existing private claim in mode %s', async mode => {
    const request = privatePlan()
    vi.stubEnv('BACKUP_STORAGE', mode)
    vi.mocked(prisma.backupPlan.findMany).mockResolvedValue([{
      backupPlanId: 'held-plan', type: 'full', tenantId: null, schedule: 'weekly',
      retention: 30, createdBy: 'admin-1', nextRunAt: null, privateClaimId: 'held',
    }] as never)
    const data = await (await GET(request)).json()
    expect(data).toMatchObject({ executed: 0, failed: 1, errors: [{ error: 'Private backup held for reconciliation' }] })
    expect(createStorage).not.toHaveBeenCalled()
    expect(createPrivateR2Writer).not.toHaveBeenCalled()
    expect(prisma.backupLog.create).not.toHaveBeenCalled()
  })

  it('accepts the x-cron-secret header', async () => {
    const response = await GET(new NextRequest(
      'http://localhost/api/cron/backups',
      { headers: { 'x-cron-secret': 'test-cron-secret' } },
    ))

    expect(response.status).toBe(200)
    expect(prisma.backupPlan.findMany).toHaveBeenCalledTimes(1)
  })

  it('processes plans sequentially and preserves the summary response', async () => {
    const events: string[] = []
    let activeBackups = 0
    let maxActiveBackups = 0

    vi.mocked(prisma.backupPlan.findMany).mockResolvedValue([
      {
        backupPlanId: 'plan-1',
        type: 'full',
        tenantId: null,
        schedule: 'hourly',
        retention: 10,
        createdBy: 'admin-1',
      },
      {
        backupPlanId: 'plan-2',
        type: 'tenant',
        tenantId: 'tenant-1',
        schedule: 'daily',
        retention: 20,
        createdBy: 'member-1',
      },
    ] as never)
    vi.mocked(prisma.backupLog.create)
      .mockResolvedValueOnce({ backupLogId: 'log-1' } as never)
      .mockResolvedValueOnce({ backupLogId: 'log-2' } as never)
    backupEngineRun.mockImplementation(async () => {
      events.push('start')
      activeBackups++
      maxActiveBackups = Math.max(maxActiveBackups, activeBackups)
      await new Promise((resolve) => setTimeout(resolve, 0))
      activeBackups--
      events.push('end')
    })
    findBackupCreator.mockImplementation(async ({ where }) => ({
      role: where.userId === 'member-1' ? 'regularUser' : 'admin',
      isActive: true,
    }))
    resolveTenantContext.mockResolvedValue({
      tenantId: 'tenant-1',
      tenantRole: 'manager',
      planFeatures: { 'backups-tiempo-real': true },
      permissions: new Set(),
    })

    const response = await GET(new NextRequest(
      'http://localhost/api/cron/backups',
      { headers: { authorization: 'Bearer test-cron-secret' } },
    ))
    const data = await response.json()

    expect(response.status).toBe(200)
    expect(data).toMatchObject({ executed: 2, failed: 0 })
    expect(maxActiveBackups).toBe(1)
    expect(events).toEqual(['start', 'end', 'start', 'end'])
    expect(prisma.backupLog.create).toHaveBeenCalledTimes(2)
    expect(prisma.backupLog.create).toHaveBeenNthCalledWith(1, expect.objectContaining({
      data: expect.objectContaining({ originPlanId: 'plan-1', type: 'full', tenantId: undefined }),
    }))
    expect(prisma.backupLog.create).toHaveBeenNthCalledWith(2, expect.objectContaining({
      data: expect.objectContaining({ originPlanId: 'plan-2', type: 'tenant', tenantId: 'tenant-1' }),
    }))
    expect(backupEngineRun).toHaveBeenNthCalledWith(
      1,
      { type: 'full', tenantId: undefined },
      'log-1',
      undefined,
      'admin-1',
    )
    expect(backupEngineRun).toHaveBeenNthCalledWith(
      2,
        { type: 'tenant', tenantId: 'tenant-1' },
      'log-2',
      undefined,
      'member-1',
    )
    expect(data.retention).toEqual({ status: 'hold', reason: 'verification-required', plans: 2 })
    expect(pruneBackups).not.toHaveBeenCalled()
    expect(prisma.backupLog.findMany).not.toHaveBeenCalled()
    expect(prisma.backupLog.updateMany).not.toHaveBeenCalled()
  })

  it('skips a tenant plan when its creator has no active tenant context', async () => {
    vi.mocked(prisma.backupPlan.findMany).mockResolvedValue([{
      backupPlanId: 'legacy-plan', type: 'tenant', tenantId: 'tenant-1',
      schedule: 'hourly', retention: 1, createdBy: 'regular-user',
    }] as never)
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      role: 'regularUser', isActive: true,
    } as never)

    const response = await GET(new NextRequest('http://localhost/api/cron/backups', {
      headers: { authorization: 'Bearer test-cron-secret' },
    }))
    const data = await response.json()

    expect(data).toMatchObject({ executed: 0, failed: 1 })
    expect(backupEngineCtor).not.toHaveBeenCalled()
    expect(pruneBackups).not.toHaveBeenCalled()
  })

  it('rejects a tenant plan when creator membership resolves to a different tenant', async () => {
    vi.mocked(prisma.backupPlan.findMany).mockResolvedValue([{
      backupPlanId: 'foreign-plan', type: 'tenant', tenantId: 'tenant-1',
      schedule: 'hourly', retention: 1, createdBy: 'regular-user',
    }] as never)
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      role: 'regularUser', isActive: true,
    } as never)
    resolveTenantContext.mockResolvedValue({
      tenantId: 'tenant-2', planFeatures: { 'backups-tiempo-real': true },
    })

    const response = await GET(new NextRequest('http://localhost/api/cron/backups', {
      headers: { authorization: 'Bearer test-cron-secret' },
    }))
    const data = await response.json()

    expect(data).toMatchObject({ executed: 0, failed: 1 })
    expect(backupEngineCtor).not.toHaveBeenCalled()
    expect(pruneBackups).not.toHaveBeenCalled()
  })

  it('allows an active platform admin tenant plan without tenant membership', async () => {
    vi.mocked(prisma.backupPlan.findMany).mockResolvedValue([{
      backupPlanId: 'admin-tenant-plan', type: 'tenant', tenantId: 'tenant-1',
      schedule: 'hourly', retention: 7, createdBy: 'admin-1',
    }] as never)
    vi.mocked(prisma.user.findUnique).mockResolvedValue({ role: 'admin', isActive: true } as never)
    resolveTenantContext.mockResolvedValue(null)

    const response = await GET(new NextRequest('http://localhost/api/cron/backups', {
      headers: { authorization: 'Bearer test-cron-secret' },
    }))
    const data = await response.json()

    expect(data).toMatchObject({ executed: 1, failed: 0 })
    expect(prisma.tenant.findUnique).toHaveBeenCalledWith({
      where: { tenantId: 'tenant-1' }, select: { tenantId: true },
    })
    expect(backupEngineRun).toHaveBeenCalledWith(
      { type: 'tenant', tenantId: 'tenant-1' }, 'log-1', undefined, 'admin-1',
    )
    expect(data.retention).toEqual({ status: 'hold', reason: 'verification-required', plans: 1 })
    expect(pruneBackups).not.toHaveBeenCalled()
  })

  it('rejects a tenant plan when its tenant no longer exists', async () => {
    vi.mocked(prisma.backupPlan.findMany).mockResolvedValue([{
      backupPlanId: 'deleted-tenant-plan', type: 'tenant', tenantId: 'deleted-tenant',
      schedule: 'hourly', retention: 1, createdBy: 'admin-1',
    }] as never)
    vi.mocked(prisma.tenant.findUnique).mockResolvedValue(null as never)

    const response = await GET(new NextRequest('http://localhost/api/cron/backups', {
      headers: { authorization: 'Bearer test-cron-secret' },
    }))
    const data = await response.json()

    expect(data).toMatchObject({ executed: 0, failed: 1 })
    expect(backupEngineCtor).not.toHaveBeenCalled()
    expect(pruneBackups).not.toHaveBeenCalled()
  })

  it('holds retention for separate due plans of the same scope without changing backup results', async () => {
    vi.mocked(prisma.backupPlan.findMany).mockResolvedValue([
      { backupPlanId: 'plan-1', type: 'full', tenantId: null,
        schedule: 'hourly', retention: 7, createdBy: 'admin-1' },
      { backupPlanId: 'plan-2', type: 'full', tenantId: null,
        schedule: 'daily', retention: 30, createdBy: 'admin-1' },
    ] as never)
    vi.mocked(prisma.backupLog.create)
      .mockResolvedValueOnce({ backupLogId: 'log-1' } as never)
      .mockResolvedValueOnce({ backupLogId: 'log-2' } as never)

    const response = await GET(new NextRequest('http://localhost/api/cron/backups', {
      headers: { authorization: 'Bearer test-cron-secret' },
    }))
    const data = await response.json()

    expect(response.status).toBe(200)
    expect(data).toMatchObject({
      executed: 2, failed: 0,
      retention: { status: 'hold', reason: 'verification-required', plans: 2 },
    })
    expect(backupEngineRun).toHaveBeenCalledTimes(2)
    expect(prisma.backupPlan.updateMany).toHaveBeenCalledTimes(2)
    expect(pruneBackups).not.toHaveBeenCalled()
    expect(prisma.backupLog.findMany).not.toHaveBeenCalled()
    expect(prisma.backupLog.updateMany).not.toHaveBeenCalled()
  })

  it('preserves the failed backup result without attempting retention', async () => {
    vi.mocked(prisma.backupPlan.findMany).mockResolvedValue([{
      backupPlanId: 'plan-1', type: 'full', tenantId: null,
      schedule: 'hourly', retention: 30, createdBy: 'admin-1',
    }] as never)
    backupEngineRun.mockRejectedValueOnce(new Error('synthetic backup failed'))
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      const response = await GET(new NextRequest('http://localhost/api/cron/backups', {
        headers: { authorization: 'Bearer test-cron-secret' },
      }))
      expect(response.status).toBe(200)
      expect(await response.json()).toMatchObject({
        executed: 0, failed: 1,
        errors: [{ planId: 'plan-1', error: 'synthetic backup failed' }],
        retention: { status: 'hold', reason: 'verification-required', plans: 0 },
      })
      expect(prisma.backupPlan.updateMany).not.toHaveBeenCalled()
      expect(pruneBackups).not.toHaveBeenCalled()
      expect(prisma.backupLog.findMany).not.toHaveBeenCalled()
      expect(prisma.backupLog.updateMany).not.toHaveBeenCalled()
    } finally {
      log.mockRestore()
    }
  })

  it('skips plans with unknown creator records before creating a backup log', async () => {
    vi.mocked(prisma.backupPlan.findMany).mockResolvedValue([{
      backupPlanId: 'orphan-plan', type: 'full', tenantId: null,
      schedule: 'hourly', retention: 1, createdBy: 'deleted-user',
    }] as never)
    vi.mocked(prisma.user.findUnique).mockResolvedValue(null as never)

    const response = await GET(new NextRequest('http://localhost/api/cron/backups', {
      headers: { authorization: 'Bearer test-cron-secret' },
    }))

    expect(response.status).toBe(200)
    expect(prisma.backupLog.create).not.toHaveBeenCalled()
    expect(backupEngineCtor).not.toHaveBeenCalled()
    expect(pruneBackups).not.toHaveBeenCalled()
  })

  it('rejects legacy global plans created by a non-admin', async () => {
    vi.mocked(prisma.backupPlan.findMany).mockResolvedValue([{
      backupPlanId: 'legacy-global-plan', type: 'full', tenantId: null,
      schedule: 'hourly', retention: 1, createdBy: 'regular-user',
    }] as never)
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      role: 'regularUser', isActive: true,
    } as never)

    const response = await GET(new NextRequest('http://localhost/api/cron/backups', {
      headers: { authorization: 'Bearer test-cron-secret' },
    }))
    const data = await response.json()

    expect(data).toMatchObject({ executed: 0, failed: 1 })
    expect(prisma.backupLog.create).not.toHaveBeenCalled()
    expect(backupEngineCtor).not.toHaveBeenCalled()
    expect(pruneBackups).not.toHaveBeenCalled()
  })
})
