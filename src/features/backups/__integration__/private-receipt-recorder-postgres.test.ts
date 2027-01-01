import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import { prisma } from '@/lib/prisma'
import { assertDisposableDatabase, assertDisposableDatabaseIdentity } from '../../../../scripts/ci/disposable-database.mjs'
import { createPrivateReceiptRecorder } from '../storage/private-receipt-recorder'
import type { PrivateBackupReceipt } from '../storage/private-backup-writer'

assertDisposableDatabase(process.env)

it('records a private receipt once, with exact plan/scope and conflict-safe concurrent replay', async () => {
  const [identity] = await prisma.$queryRaw<Array<{ databaseName: string; roleName: string; serverPort: number }>>`
    SELECT current_database() AS "databaseName", current_user AS "roleName", inet_server_port() AS "serverPort"
  `
  assertDisposableDatabaseIdentity(identity, process.env)
  const suffix = randomUUID()
  const user = await prisma.user.create({ data: {
    name: 'qa-private-recorder-' + suffix, email: suffix + '@test.invalid',
    password: 'synthetic-only', role: 'regularUser', isActive: true,
  } })
  const plan = 'qa-plan-' + suffix
  const create = (originPlanId: string | null) => prisma.backupLog.create({
    data: { type: 'full', status: 'running', originPlanId, createdBy: user.userId },
  })
  const receiptFor = (backupLogId: string): PrivateBackupReceipt => ({
    objectKey: 'app-backups/v1/global/' + backupLogId + '.age',
    scope: { kind: 'global' }, format: 'age-v1', evidence: 'readback_ok',
    ciphertextBytes: 120, ciphertextSha256: 'a'.repeat(64),
  })
  const a = await create(plan)
  const receipt = receiptFor(a.backupLogId)
  const record = createPrivateReceiptRecorder(prisma, a.backupLogId, plan)
  const wrongPlan = createPrivateReceiptRecorder(prisma, a.backupLogId, 'qa-other-' + suffix)
  await expect(wrongPlan(receipt)).rejects.toThrow('Private receipt conflict')
  await expect(record({ ...receipt, ciphertextSha256: 'bad' })).rejects.toThrow('Invalid private receipt')
  await expect(record({ ...receipt, scope: { kind: 'visual-config' } })).rejects.toThrow('Invalid private receipt')
  expect(await prisma.backupLog.findUnique({ where: { backupLogId: a.backupLogId } }))
    .toMatchObject({ status: 'running', privateObjectKey: null, privateReadbackAt: null })

  await Promise.all([record(receipt), record(receipt)])
  const before = await prisma.backupLog.findUniqueOrThrow({ where: { backupLogId: a.backupLogId } })
  expect(before).toMatchObject({
    status: 'completed', originPlanId: plan, fileUrl: receipt.objectKey,
    privateObjectKey: receipt.objectKey, privateFormat: receipt.format,
    privateCiphertextBytes: receipt.ciphertextBytes, privateCiphertextSha256: receipt.ciphertextSha256,
  })
  expect(before.privateReadbackAt).toBeInstanceOf(Date)
  expect(before.completedAt).toEqual(before.privateReadbackAt)
  await record(receipt)
  await expect(record({ ...receipt, ciphertextSha256: 'b'.repeat(64) })).rejects.toThrow('Private receipt conflict')
  expect(await prisma.backupLog.findUniqueOrThrow({ where: { backupLogId: a.backupLogId } })).toEqual(before)

  const b = await create(null)
  const bReceipt = receiptFor(b.backupLogId)
  const bRecord = createPrivateReceiptRecorder(prisma, b.backupLogId, null)
  await expect(bRecord(receipt)).rejects.toThrow('Invalid private receipt')
  const outcomes = await Promise.allSettled([bRecord(bReceipt),
    bRecord({ ...bReceipt, ciphertextSha256: 'b'.repeat(64) })])
  expect(outcomes.map(result => result.status).sort()).toEqual(['fulfilled', 'rejected'])
  const bPersisted = await prisma.backupLog.findUniqueOrThrow({ where: { backupLogId: b.backupLogId } })
  expect(bPersisted).toMatchObject({ status: 'completed', originPlanId: null, privateObjectKey: bReceipt.objectKey })
  expect(['a'.repeat(64), 'b'.repeat(64)]).toContain(bPersisted.privateCiphertextSha256)

  const native = await create(plan)
  const nativeRecord = createPrivateReceiptRecorder(prisma, native.backupLogId, plan)
  const nativeReceipt = { ...receiptFor(native.backupLogId), format: 'age-pgdump-v1' as const,
    objectKey: 'app-backups/v2/global/' + native.backupLogId + '.age' }
  await expect(nativeRecord({ ...nativeReceipt, format: 'age-v1' })).rejects.toThrow('Invalid private receipt')
  await nativeRecord(nativeReceipt)
  await nativeRecord(nativeReceipt)
  expect(await prisma.backupLog.findUniqueOrThrow({ where: { backupLogId: native.backupLogId } }))
    .toMatchObject({ privateFormat: nativeReceipt.format, privateObjectKey: nativeReceipt.objectKey, status: 'completed' })

  const legacy = await prisma.backupLog.create({ data: {
    type: 'full', status: 'completed', fileUrl: 'qa-legacy.gz', createdBy: user.userId,
  } })
  await expect(createPrivateReceiptRecorder(prisma, legacy.backupLogId, null)(receiptFor(legacy.backupLogId)))
    .rejects.toThrow('Private receipt conflict')
  expect(await prisma.backupLog.findUniqueOrThrow({ where: { backupLogId: legacy.backupLogId } })).toEqual(legacy)
})
