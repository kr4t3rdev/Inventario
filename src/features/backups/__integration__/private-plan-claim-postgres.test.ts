import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import { prisma } from '@/lib/prisma'
import { assertDisposableDatabase, assertDisposableDatabaseIdentity } from '../../../../scripts/ci/disposable-database.mjs'
import { claimPrivatePlan, completePrivatePlan } from '../storage/private-plan-claim'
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
