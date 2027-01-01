import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import { prisma } from '@/lib/prisma'
import { assertDisposableDatabase, assertDisposableDatabaseIdentity } from '../../../../scripts/ci/disposable-database.mjs'
import { claimPrivatePlan, completePrivatePlan, reconcileFailedPrivatePlan } from '../storage/private-plan-claim'
import { createPrivateReceiptRecorder } from '../storage/private-receipt-recorder'

assertDisposableDatabase(process.env)

it('claims one due full plan, holds ambiguity, and releases only on its persisted receipt', async () => {
  const [identity] = await prisma.$queryRaw<Array<{ databaseName: string; roleName: string; serverPort: number }>>`
    SELECT current_database() AS "databaseName", current_user AS "roleName", inet_server_port() AS "serverPort"
  `
  assertDisposableDatabaseIdentity(identity, process.env)
  const suffix = randomUUID()
  const user = await prisma.user.create({ data: {
    name: 'qa-private-claim-' + suffix, email: suffix + '@test.invalid',
    password: 'synthetic-only', role: 'admin', isActive: true,
  } })
  const now = new Date()
  const next = new Date(now.getTime() + 60_000)
  const plan = await prisma.backupPlan.create({ data: {
    type: 'full', createdBy: user.userId, schedule: 'hourly', nextRunAt: null,
  } })
  const other = await prisma.backupPlan.create({ data: {
    type: 'full', createdBy: user.userId, schedule: 'hourly', nextRunAt: next,
  } })
  expect(plan).toMatchObject({ privateClaimId: null, privateClaimedAt: null })
  await expect(prisma.backupPlan.updateMany({
    where: { backupPlanId: other.backupPlanId }, data: { privateClaimId: randomUUID() },
  })).rejects.toThrow()
  expect(await prisma.backupPlan.findUniqueOrThrow({ where: { backupPlanId: other.backupPlanId } })).toEqual(other)
  const ids = [randomUUID(), randomUUID()]
  const got = await Promise.all(ids.map(id => claimPrivatePlan(prisma, plan, id, now)))
  expect(got.filter(Boolean)).toHaveLength(1)
  const winner = ids[got.indexOf(true)]
  const held = await prisma.backupPlan.findUniqueOrThrow({ where: { backupPlanId: plan.backupPlanId } })
  expect(held).toMatchObject({ privateClaimId: winner, privateClaimedAt: now, nextRunAt: null, lastRunAt: null })
  expect(await claimPrivatePlan(prisma, plan, randomUUID(), next)).toBe(false)
  expect(await claimPrivatePlan(prisma, other, randomUUID(), now)).toBe(false)
  expect(await claimPrivatePlan(prisma, { ...other, nextRunAt: null }, randomUUID(), now)).toBe(false)
  await expect(completePrivatePlan(prisma, plan, winner, now, next)).rejects.toThrow('receipt unavailable')
  expect(await prisma.backupPlan.findUniqueOrThrow({ where: { backupPlanId: plan.backupPlanId } })).toEqual(held)
  await prisma.backupLog.create({ data: {
    backupLogId: winner, originPlanId: plan.backupPlanId, type: 'full', status: 'running', createdBy: user.userId,
  } })
  await createPrivateReceiptRecorder(prisma, winner, plan.backupPlanId)({
    objectKey: 'app-backups/v1/global/' + winner + '.age', scope: { kind: 'global' },
    format: 'age-v1', evidence: 'readback_ok', ciphertextBytes: 120, ciphertextSha256: 'a'.repeat(64),
  })
  await expect(completePrivatePlan(prisma, plan, randomUUID(), now, next)).rejects.toThrow('receipt unavailable')
  await completePrivatePlan(prisma, plan, winner, now, next)
  expect(await prisma.backupPlan.findUniqueOrThrow({ where: { backupPlanId: plan.backupPlanId } }))
    .toMatchObject({ privateClaimId: null, privateClaimedAt: null, lastRunAt: now, nextRunAt: next })
  expect(await claimPrivatePlan(prisma, plan, randomUUID(), next)).toBe(false)
  expect(await prisma.backupPlan.findUniqueOrThrow({ where: { backupPlanId: other.backupPlanId } })).toEqual(other)
})

it('reconciles only a terminal failed claim with exact absence evidence, atomically disabling it', async () => {
  const [identity] = await prisma.$queryRaw<Array<{ databaseName: string; roleName: string; serverPort: number }>>`
    SELECT current_database() AS "databaseName", current_user AS "roleName", inet_server_port() AS "serverPort"
  `
  assertDisposableDatabaseIdentity(identity, process.env)
  const suffix = randomUUID()
  const user = await prisma.user.create({ data: {
    name: 'qa-reconcile-' + suffix, email: suffix + '@test.invalid',
    password: 'synthetic-only', role: 'admin', isActive: true,
  } })
  const now = new Date()
  const failedAt = new Date(now.getTime() + 1)
  const plan = await prisma.backupPlan.create({ data: {
    type: 'full', createdBy: user.userId, schedule: 'hourly', nextRunAt: null,
  } })
  const other = await prisma.backupPlan.create({ data: {
    type: 'full', createdBy: user.userId, schedule: 'hourly', nextRunAt: null,
  } })
  const claim = randomUUID()
  expect(await claimPrivatePlan(prisma, plan, claim, now)).toBe(true)
  const held = await prisma.backupPlan.findUniqueOrThrow({ where: { backupPlanId: plan.backupPlanId } })
  const input = { planId: plan.backupPlanId, claimedAt: now, actorId: user.userId }
  const where = { backupLogId: claim }
  const auditWhere = { entidad: 'BackupPlan', entidadId: plan.backupPlanId, accion: 'PRIVATE_FAILED_CLAIM_RECONCILED' }
  const legacyKey = 'app-backups/v1/global/' + claim + '.age'
  const nativeKey = 'app-backups/v2/global/' + claim + '.age'
  const missing = async (key: string) => [legacyKey, nativeKey].includes(key)
  const run = (probe = missing) => reconcileFailedPrivatePlan(prisma, input, probe)
  await expect(run()).rejects.toThrow('Failed private claim unavailable')
  await prisma.backupLog.create({ data: {
    ...where, originPlanId: plan.backupPlanId, type: 'full', status: 'running', createdBy: user.userId,
  } })
  await expect(run()).rejects.toThrow('Failed private claim unavailable')
  await prisma.backupLog.update({ where, data: { status: 'failed', errorMessage: 'Private backup failed', completedAt: failedAt } })
  const log = await prisma.backupLog.findUniqueOrThrow({ where })
  await expect(reconcileFailedPrivatePlan(prisma, { ...input, claimedAt: failedAt }, missing))
    .rejects.toThrow('Private plan claim changed')
  await expect(run(async () => false)).rejects.toThrow('Private object absence not verified')
  await expect(run(async key => key === legacyKey)).rejects.toThrow('Private object absence not verified')
  await expect(run(async key => key === nativeKey)).rejects.toThrow('Private object absence not verified')
  await expect(run(async () => { throw new Error('ambiguous probe') })).rejects.toThrow('ambiguous probe')
  await prisma.backupLog.update({ where, data: { fileName: 'unexpected-existing-name' } })
  await expect(run()).rejects.toThrow('Failed private claim unavailable')
  await prisma.backupLog.update({ where, data: { fileName: null, originPlanId: other.backupPlanId } })
  await expect(run()).rejects.toThrow('Failed private claim unavailable')
  await prisma.backupLog.update({ where, data: { originPlanId: plan.backupPlanId } })
  expect(await prisma.backupPlan.findUniqueOrThrow({ where: { backupPlanId: plan.backupPlanId } })).toEqual(held)
  expect(await prisma.auditLog.count({ where: auditWhere })).toBe(0)
  const outcomes = await Promise.allSettled([run(), run()])
  expect(outcomes.filter(outcome => outcome.status === 'fulfilled')).toHaveLength(1)
  const released = await prisma.backupPlan.findUniqueOrThrow({ where: { backupPlanId: plan.backupPlanId } })
  expect(released).toMatchObject({ enabled: false, privateClaimId: null, privateClaimedAt: null,
    nextRunAt: held.nextRunAt, lastRunAt: held.lastRunAt })
  expect(await prisma.backupLog.findUniqueOrThrow({ where })).toEqual(log)
  expect(await prisma.backupPlan.findUniqueOrThrow({ where: { backupPlanId: other.backupPlanId } })).toEqual(other)
  const audits = await prisma.auditLog.findMany({ where: auditWhere })
  expect(audits).toHaveLength(1)
  expect(audits[0]).toMatchObject({ usuarioId: user.userId, detalles: {
    claimId: claim, objectKeys: [legacyKey, nativeKey],
    failedAt: failedAt.toISOString(), checkedAt: expect.any(String),
    evidence: 'both_head_object_404', disabled: true,
  } })
  await expect(run()).rejects.toThrow('Private plan claim changed')
  expect(await prisma.auditLog.count({ where: auditWhere })).toBe(1)
})
