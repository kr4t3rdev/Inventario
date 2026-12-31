import type { PrismaClient } from '@/generated/prisma/client'

type PlanSnapshot = {
  backupPlanId: string
  createdBy: string
  schedule: string
  nextRunAt: Date | null
}

const planIdentity = (plan: PlanSnapshot) => ({
  backupPlanId: plan.backupPlanId, createdBy: plan.createdBy, schedule: plan.schedule,
  nextRunAt: plan.nextRunAt, type: 'full' as const, tenantId: null, enabled: true,
})

/** Durable claim. No expiry or automatic reclaim of an ambiguous execution. */
export async function claimPrivatePlan(
  prisma: Pick<PrismaClient, 'backupPlan'>, plan: PlanSnapshot, claimId: string, now: Date,
): Promise<boolean> {
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(claimId) || claimId.trim() !== claimId ||
      (plan.nextRunAt !== null && plan.nextRunAt > now)) return false
  const result = await prisma.backupPlan.updateMany({
    where: { ...planIdentity(plan), privateClaimId: null, privateClaimedAt: null },
    data: { privateClaimId: claimId, privateClaimedAt: now },
  })
  return result.count === 1
}

/** Release the matching claim and advance the schedule only with persisted receipt evidence. */
export async function completePrivatePlan(
  prisma: Pick<PrismaClient, '$transaction'>, plan: PlanSnapshot, claimId: string,
  completedAt: Date, nextRunAt: Date,
): Promise<void> {
  if (!(nextRunAt > completedAt)) throw new Error('Invalid private plan schedule')
  await prisma.$transaction(async tx => {
    const receipt = await tx.backupLog.findFirst({
      where: {
        backupLogId: claimId, originPlanId: plan.backupPlanId, type: 'full',
        tenantId: null, status: 'completed', privateObjectKey: { not: null }, privateReadbackAt: { not: null },
      },
      select: { backupLogId: true },
    })
    if (!receipt) throw new Error('Private plan receipt unavailable')
    const result = await tx.backupPlan.updateMany({
      where: { ...planIdentity(plan), privateClaimId: claimId, privateClaimedAt: { not: null } },
      data: { privateClaimId: null, privateClaimedAt: null, lastRunAt: completedAt, nextRunAt },
    })
    if (result.count !== 1) throw new Error('Private plan claim changed')
  })
}

/** RED: explicit reconciliation is not implemented yet. */
export const reconcileFailedPrivatePlan: (
  prisma: Pick<PrismaClient, '$transaction'>,
  input: { planId: string; claimedAt: Date; actorId: string },
  proveAbsent: (objectKey: string) => Promise<boolean>,
) => Promise<void> = async () => {
  throw new Error('Private plan claim changed')
}
