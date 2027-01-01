import type { PrismaClient } from '@/generated/prisma/client'
import type { PrivateBackupWriterPorts } from './private-backup-writer'

const ID = /^[A-Za-z0-9_-]{1,80}$/

function validId(id: unknown): id is string {
  return typeof id === 'string' && id.trim() === id && ID.test(id)
}

/** The receipt and completion are persisted together; only exact replay is idempotent. */
export function createPrivateReceiptRecorder(
  prisma: Pick<PrismaClient, '$transaction'>,
  backupLogId: string,
  originPlanId: string | null,
): PrivateBackupWriterPorts['record'] {
  if (!validId(backupLogId) || (originPlanId !== null && !validId(originPlanId))) {
    throw new Error('Invalid private receipt context')
  }
  return async receipt => {
    const format = receipt?.format
    const key = `app-backups/${format === 'age-pgdump-v1' ? 'v2' : 'v1'}/global/${backupLogId}.age`
    if (!receipt || receipt.scope?.kind !== 'global' || 'tenantId' in receipt.scope ||
        receipt.objectKey !== key || (format !== 'age-v1' && format !== 'age-pgdump-v1') || receipt.evidence !== 'readback_ok' ||
        !Number.isSafeInteger(receipt.ciphertextBytes) || receipt.ciphertextBytes < 1 ||
        receipt.ciphertextBytes > 65 * 1024 * 1024 ||
        typeof receipt.ciphertextSha256 !== 'string' || receipt.ciphertextSha256.length !== 64 ||
        !/^[a-f0-9]{64}$/.test(receipt.ciphertextSha256)) {
      throw new Error('Invalid private receipt')
    }
    const identity = { backupLogId, originPlanId, type: 'full' as const, tenantId: null }
    const evidence = {
      fileUrl: key, fileName: `${backupLogId}.age`, fileSize: receipt.ciphertextBytes,
      privateObjectKey: key, privateFormat: format, privateCiphertextBytes: receipt.ciphertextBytes,
      privateCiphertextSha256: receipt.ciphertextSha256,
    }
    await prisma.$transaction(async tx => {
      const observedAt = new Date()
      const updated = await tx.backupLog.updateMany({
        where: {
          ...identity, status: 'running', fileUrl: null, fileName: null, fileSize: null, completedAt: null,
          privateObjectKey: null, privateFormat: null, privateCiphertextBytes: null,
          privateCiphertextSha256: null, privateReadbackAt: null,
        },
        data: { ...evidence, status: 'completed', privateReadbackAt: observedAt, completedAt: observedAt },
      })
      if (updated.count === 1) return
      const existing = await tx.backupLog.findFirst({
        where: {
          ...identity, ...evidence, status: 'completed',
          privateReadbackAt: { not: null }, completedAt: { not: null },
        },
        select: { backupLogId: true },
      })
      if (updated.count !== 0 || !existing) throw new Error('Private receipt conflict')
    })
  }
}
