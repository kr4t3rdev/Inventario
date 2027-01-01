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

/** Reconcile a terminal failure only after evidence of the exact object's absence. */
export async function reconcileFailedPrivatePlan(
  prisma: Pick<PrismaClient, '$transaction'>,
  input: { planId: string; claimedAt: Date; actorId: string },
  proveAbsent: (objectKey: string) => Promise<boolean>,
): Promise<void> {
  const id = /^[A-Za-z0-9_-]{1,80}$/
  if (!id.test(input.planId) || !id.test(input.actorId) || !Number.isFinite(input.claimedAt.getTime())) {
    throw new Error('Invalid reconciliation request')
  }
  await prisma.$transaction(async tx => {
    const plan = await tx.backupPlan.findFirst({ where: {
      backupPlanId: input.planId, type: 'full', tenantId: null, enabled: true,
      privateClaimId: { not: null }, privateClaimedAt: input.claimedAt,
    } })
    const claim = plan?.privateClaimId
    if (!plan || !claim || !id.test(claim)) throw new Error('Private plan claim changed')
    const failed = await tx.backupLog.findFirst({ where: {
      backupLogId: claim, originPlanId: plan.backupPlanId, createdBy: plan.createdBy,
      type: 'full', tenantId: null, status: 'failed', completedAt: { not: null },
      errorMessage: 'Private backup failed',
      privateObjectKey: null, privateFormat: null, privateCiphertextBytes: null,
      privateCiphertextSha256: null, privateReadbackAt: null,
      fileName: null, fileUrl: null, fileSize: null,
    } })
    if (!failed?.completedAt || failed.completedAt < input.claimedAt) throw new Error('Failed private claim unavailable')
    // A failed claim may belong to either release; neither object may exist.
    const objectKeys = ['v1', 'v2'].map(version => `app-backups/${version}/global/${claim}.age`)
    if (!(await Promise.all(objectKeys.map(proveAbsent))).every(value => value === true)) {
      throw new Error('Private object absence not verified')
    }
    const checkedAt = new Date()
    const updated = await tx.backupPlan.updateMany({ where: {
      ...planIdentity(plan), privateClaimId: claim, privateClaimedAt: input.claimedAt,
      updatedAt: plan.updatedAt,
    }, data: { enabled: false, privateClaimId: null, privateClaimedAt: null } })
    if (updated.count !== 1) throw new Error('Private plan claim changed')
    await tx.auditLog.create({ data: {
      entidad: 'BackupPlan', entidadId: plan.backupPlanId, accion: 'PRIVATE_FAILED_CLAIM_RECONCILED',
      usuarioId: input.actorId, detalles: {
        claimId: claim, objectKeys, failedAt: failed.completedAt.toISOString(),
        checkedAt: checkedAt.toISOString(), evidence: 'both_head_object_404', disabled: true,
      },
    } })
  }, { isolationLevel: 'Serializable', timeout: 20_000 })
}
