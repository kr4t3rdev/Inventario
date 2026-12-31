import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/server-actions/get-current-user')
vi.mock('../storage/private-r2-absence-probe', () => ({ createPrivateR2AbsenceProbe: vi.fn() }))
vi.mock('../storage/private-plan-claim', () => ({ reconcileFailedPrivatePlan: vi.fn() }))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('@/lib/services/tenant-scope', () => ({
  requireFeature: vi.fn(),
  requireTenant: (user: AuthenticatedUser) => user.tenantId,
}))

const { mockPrisma } = vi.hoisted(() => ({
  mockPrisma: {
    tenant: { findUnique: vi.fn() },
    backupPlan: {
      findUnique: vi.fn(), findFirst: vi.fn(), findMany: vi.fn(), create: vi.fn(),
      update: vi.fn(), updateMany: vi.fn(), delete: vi.fn(), deleteMany: vi.fn(),
    },
  },
}))
vi.mock('@/lib/prisma', () => ({ prisma: mockPrisma }))
vi.mock('@/lib/db/platform-prisma', () => ({ prismaPlatform: mockPrisma }))

import { getCurrentUser } from '@/lib/server-actions/get-current-user'
import { prisma } from '@/lib/prisma'
import { createPlanAction, deletePlanAction, getPlansAction, updatePlanAction, reconcilePlanAction } from '../actions-plans'
import { createPrivateR2AbsenceProbe } from '../storage/private-r2-absence-probe'
import { reconcileFailedPrivatePlan } from '../storage/private-plan-claim'
import type { AuthenticatedUser } from '@/lib/auth-middleware'

const mockUser: AuthenticatedUser = {
  userId: 'admin-1',
  name: 'Admin',
  email: 'admin@test.com',
  role: 'admin',
  isActive: true,
}
const tenantUser: AuthenticatedUser = {
  userId: 'user-1',
  name: 'Tenant user',
  email: 'user@test.com',
  role: 'regularUser',
  tenantId: 'tenant-1',
  isActive: true,
}

describe('backup plan actions', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-05-24T10:07:00.000Z'))
    vi.clearAllMocks()
    vi.mocked(getCurrentUser).mockResolvedValue(mockUser)
    vi.mocked(prisma.backupPlan.findUnique).mockResolvedValue({
      backupPlanId: 'plan-1',
      type: 'full',
      tenantId: null,
      schedule: 'hourly',
      enabled: false,
      retention: 30,
    } as never)
    vi.mocked(prisma.backupPlan.findFirst).mockResolvedValue({
      backupPlanId: 'plan-1', type: 'full', tenantId: null,
      schedule: 'hourly', enabled: false, retention: 30,
    } as never)
    vi.mocked(prisma.tenant.findUnique).mockResolvedValue({ tenantId: 'tenant-1' } as never)
    vi.mocked(prisma.backupPlan.update).mockImplementation(
      (async ({ data }: any) => ({
        backupPlanId: 'plan-1',
        ...data,
      })) as never,
    )
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('recalculates nextRunAt when re-enabling a disabled plan', async () => {
    const result = await updatePlanAction({
      planId: 'plan-1',
      enabled: true,
    })

    expect(result.success).toBe(true)
    expect(prisma.backupPlan.update).toHaveBeenCalledWith({
      where: { backupPlanId: 'plan-1', privateClaimId: null },
      data: {
        enabled: true,
        nextRunAt: expect.any(Date),
      },
    })
  })

  it('recalculates nextRunAt when changing the schedule', async () => {
    vi.mocked(prisma.backupPlan.findUnique).mockResolvedValue({
      backupPlanId: 'plan-1',
      type: 'full',
      tenantId: null,
      schedule: 'hourly',
      enabled: true,
      retention: 30,
    } as never)

    const result = await updatePlanAction({
      planId: 'plan-1',
      schedule: '*/15 * * * *',
    })

    expect(result.success).toBe(true)
    expect(prisma.backupPlan.update).toHaveBeenCalledWith({
      where: { backupPlanId: 'plan-1', privateClaimId: null },
      data: {
        schedule: '*/15 * * * *',
        nextRunAt: expect.any(Date),
      },
    })
  })

  it('keeps a claimed plan unchanged even for the platform admin', async () => {
    const held = { backupPlanId: 'plan-1', privateClaimId: 'synthetic-claim' }
    vi.mocked(prisma.backupPlan.findFirst).mockResolvedValue(held as never)
    vi.mocked(prisma.backupPlan.findUnique).mockResolvedValue(held as never)
    const update = await updatePlanAction({ planId: 'plan-1', enabled: false })
    const remove = await deletePlanAction({ planId: 'plan-1' })
    expect(update).toMatchObject({ success: false, error: { code: 'PRIVATE_PLAN_HELD' } })
    expect(remove).toMatchObject({ success: false, error: { code: 'PRIVATE_PLAN_HELD' } })
    expect(prisma.backupPlan.update).not.toHaveBeenCalled()
    expect(prisma.backupPlan.updateMany).not.toHaveBeenCalled()
    expect(prisma.backupPlan.delete).not.toHaveBeenCalled()
    expect(prisma.backupPlan.deleteMany).not.toHaveBeenCalled()
  })

  it('lists only claim date, not the claim identifier', async () => {
    vi.mocked(prisma.backupPlan.findMany).mockResolvedValue([] as never)
    await getPlansAction()
    const select = vi.mocked(prisma.backupPlan.findMany).mock.calls[0][0]?.select
    expect(select).toMatchObject({ privateClaimedAt: true })
    expect(select).not.toHaveProperty('privateClaimId')
  })

  it('denies tenant users global and foreign plan creation', async () => {
    vi.mocked(getCurrentUser).mockResolvedValue(tenantUser)

    const global = await createPlanAction({ type: 'full', schedule: 'hourly', retention: 30 })
    const foreign = await createPlanAction({
      type: 'tenant', tenantId: 'tenant-2', schedule: 'hourly', retention: 30,
    })

    expect(global.success).toBe(false)
    expect(foreign.success).toBe(false)
    expect(prisma.backupPlan.create).not.toHaveBeenCalled()
  })

  it('creates only an own-tenant plan for a tenant user', async () => {
    vi.mocked(getCurrentUser).mockResolvedValue(tenantUser)
    vi.mocked(prisma.backupPlan.create).mockResolvedValue({ backupPlanId: 'plan-own' } as never)

    const result = await createPlanAction({
      type: 'tenant', tenantId: 'tenant-1', schedule: 'hourly', retention: 30,
    })

    expect(result.success).toBe(true)
    expect(prisma.backupPlan.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ type: 'tenant', tenantId: 'tenant-1' }),
    }))
  })

  it('lists only the actor tenant plans', async () => {
    vi.mocked(getCurrentUser).mockResolvedValue(tenantUser)
    vi.mocked(prisma.backupPlan.findMany).mockResolvedValue([] as never)

    await getPlansAction()

    expect(prisma.backupPlan.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { tenantId: 'tenant-1', type: 'tenant' },
    }))
  })

  it('hides foreign/global plans on update and does not mutate them', async () => {
    vi.mocked(getCurrentUser).mockResolvedValue(tenantUser)
    vi.mocked(prisma.backupPlan.findFirst).mockResolvedValue(null as never)

    const result = await updatePlanAction({ planId: 'foreign-plan', enabled: false })

    expect(result.success).toBe(false)
    expect(prisma.backupPlan.findFirst).toHaveBeenCalledWith({
      where: { backupPlanId: 'foreign-plan', tenantId: 'tenant-1', type: 'tenant' },
    })
    expect(prisma.backupPlan.update).not.toHaveBeenCalled()
    expect(prisma.backupPlan.updateMany).not.toHaveBeenCalled()
  })

  it('keeps tenant/type immutable when tenant user updates an own plan', async () => {
    vi.mocked(getCurrentUser).mockResolvedValue(tenantUser)
    vi.mocked(prisma.backupPlan.findFirst).mockResolvedValue({
      backupPlanId: 'plan-own', type: 'tenant', tenantId: 'tenant-1',
      schedule: 'hourly', enabled: false, retention: 30,
    } as never)
    vi.mocked(prisma.backupPlan.updateMany).mockResolvedValue({ count: 1 } as never)

    const result = await updatePlanAction({
      planId: 'plan-own', enabled: true, tenantId: 'tenant-2', type: 'full',
    } as never)

    expect(result.success).toBe(true)
    expect(prisma.backupPlan.updateMany).toHaveBeenCalledWith({
      where: { backupPlanId: 'plan-own', tenantId: 'tenant-1', type: 'tenant', privateClaimId: null },
      data: { enabled: true, nextRunAt: expect.any(Date) },
    })
  })

  it('hides foreign/global plans on delete and does not delete them', async () => {
    vi.mocked(getCurrentUser).mockResolvedValue(tenantUser)
    vi.mocked(prisma.backupPlan.deleteMany).mockResolvedValue({ count: 0 } as never)

    const result = await deletePlanAction({ planId: 'foreign-plan' })

    expect(result.success).toBe(false)
    expect(prisma.backupPlan.deleteMany).toHaveBeenCalledWith({
      where: { backupPlanId: 'foreign-plan', tenantId: 'tenant-1', type: 'tenant', privateClaimId: null },
    })
    expect(prisma.backupPlan.delete).not.toHaveBeenCalled()
  })
})

describe('private failed plan reconciliation action', () => {
  const input = { planId: 'plan-1', claimedAt: '2026-05-24T10:00:00.000Z', quiesced: true as const }
  const probe = vi.fn(async () => true)
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(getCurrentUser).mockResolvedValue(mockUser)
    vi.stubEnv('BACKUP_STORAGE', 'private-r2')
    vi.stubEnv('BACKUP_R2_ACCOUNT_ID', 'a'.repeat(32))
    vi.stubEnv('BACKUP_R2_BUCKET', 'synthetic-bucket')
    vi.stubEnv('BACKUP_R2_ACCESS_KEY_ID', 'synthetic-key')
    vi.stubEnv('BACKUP_R2_SECRET_ACCESS_KEY', 'synthetic-secret')
    vi.mocked(createPrivateR2AbsenceProbe).mockReturnValue(probe)
    vi.mocked(reconcileFailedPrivatePlan).mockResolvedValue(undefined)
  })
  afterEach(() => vi.unstubAllEnvs())

  it('denies tenant, unauthenticated or inactive actors before probing', async () => {
    for (const user of [tenantUser, { ...mockUser, isActive: false }, null]) {
      vi.mocked(getCurrentUser).mockResolvedValue(user)
      expect((await reconcilePlanAction(input)).success).toBe(false)
    }
    expect(createPrivateR2AbsenceProbe).not.toHaveBeenCalled()
    expect(reconcileFailedPrivatePlan).not.toHaveBeenCalled()
  })

  it('requires canonical date, explicit quiescence and private mode', async () => {
    for (const bad of [{ ...input, quiesced: false }, { ...input, claimedAt: 'invalid' },
      { ...input, claimedAt: '2026-05-24T10:00:00Z' }, { ...input, planId: '../other' }]) {
      expect((await reconcilePlanAction(bad as typeof input)).success).toBe(false)
    }
    vi.stubEnv('BACKUP_STORAGE', 'localfs')
    expect((await reconcilePlanAction(input)).success).toBe(false)
    expect(createPrivateR2AbsenceProbe).not.toHaveBeenCalled()
  })

  it('uses the authenticated actor and configured probe, not client-supplied key or actor', async () => {
    const result = await reconcilePlanAction({ ...input, actorId: 'other', objectKey: 'forged' } as typeof input)
    expect(result.success).toBe(true)
    expect(createPrivateR2AbsenceProbe).toHaveBeenCalledWith({
      mode: 'private-r2', accountId: 'a'.repeat(32), bucket: 'synthetic-bucket',
      accessKeyId: 'synthetic-key', secretAccessKey: 'synthetic-secret',
    })
    expect(reconcileFailedPrivatePlan).toHaveBeenCalledWith(prisma,
      { planId: 'plan-1', claimedAt: new Date(input.claimedAt), actorId: mockUser.userId }, probe)
  })

  it('returns a safe held response when the exact absence is not established', async () => {
    vi.mocked(reconcileFailedPrivatePlan).mockRejectedValueOnce(new Error('provider details'))
    expect(await reconcilePlanAction(input)).toMatchObject({ success: false, error: { code: 'PRIVATE_PLAN_HELD' } })
  })
})
