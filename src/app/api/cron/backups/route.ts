/**
 * @description Cron endpoint for scheduled backups (Railway Cron / any HTTP cron).
 *
 * Triggered by Railway Cron (GET). Process:
 * 1. Authenticate via the required CRON_SECRET env var
 * 2. Query enabled BackupPlans where nextRunAt <= now() or nextRunAt IS NULL
 * 3. For each plan: run backup via BackupEngine, update lastRunAt/nextRunAt
 * 4. Report backup results and hold automatic retention pending verification
 *
 * Railway configuration:
 *   - Create a Railway Cron job pointing to GET /api/cron/backups
 *   - No Docker/VM needed — runs as a serverless function or long-running instance
 *   - Set CRON_SECRET as a required secret for the cron request
 *
 * @module app/api/cron/backups
 */
import { NextResponse } from 'next/server'
import { randomUUID } from 'node:crypto'
import { prismaPlatform as prisma } from '@/lib/db/platform-prisma'
import { BackupEngine } from '@/features/backups/backup-engine'
import { createStorage } from '@/features/backups/storage'
import { privateBackupDiagnostic, type PrivateBackupPhase } from '@/features/backups/storage/private-backup-writer'
import { createPrivateR2Writer } from '@/features/backups/storage/private-r2-writer'
import { dumpGlobalPostgres } from '@/features/backups/storage/pg-dump-global'
import { createPrivateReceiptRecorder } from '@/features/backups/storage/private-receipt-recorder'
import { claimPrivatePlan, completePrivatePlan } from '@/features/backups/storage/private-plan-claim'
import { calculateNextRun } from '@/features/backups/cron-utils'
import { resolveTenantContext } from '@/lib/auth-middleware'
import type { BackupType } from '@/generated/prisma/client'

type AuthorizedPruneScope =
  | { kind: 'tenant'; tenantId: string }
  | { kind: 'global'; type: 'full' | 'config' }

async function authorizePersistedPlan(plan: {
  type: BackupType
  tenantId: string | null
  createdBy: string
}): Promise<AuthorizedPruneScope | null> {
  const creator = await prisma.user.findUnique({
    where: { userId: plan.createdBy },
    select: { role: true, isActive: true },
  })
  if (!creator?.isActive) return null

  if (plan.type === 'full' || plan.type === 'config') {
    if (creator.role !== 'admin' || plan.tenantId !== null) return null
    return { kind: 'global', type: plan.type }
  }

  if (plan.type !== 'tenant' || !plan.tenantId) return null
  const tenant = await prisma.tenant.findUnique({
    where: { tenantId: plan.tenantId },
    select: { tenantId: true },
  })
  if (!tenant) return null
  if (creator.role === 'admin') {
    return { kind: 'tenant', tenantId: plan.tenantId }
  }

  const tenantContext = await resolveTenantContext(plan.createdBy, plan.tenantId)
  if (!tenantContext || tenantContext.tenantId !== plan.tenantId) return null
  if (tenantContext.planFeatures?.['backups-tiempo-real'] !== true) {
    return null
  }

  return { kind: 'tenant', tenantId: plan.tenantId }
}

/**
 * @description Validates the cron request via CRON_SECRET env var.
 */
function validateCronRequest(request: Request): { valid: boolean; reason?: string } {
  const cronSecret = process.env.CRON_SECRET

  // Fail closed: this endpoint mutates backup state and must never be public.
  if (!cronSecret) return { valid: false, reason: 'Cron secret is not configured' }

  // Check Authorization header or x-cron-secret header
  const authHeader = request.headers.get('authorization')
  const cronHeader = request.headers.get('x-cron-secret')

  const provided = authHeader?.replace('Bearer ', '') ?? cronHeader ?? ''

  if (provided !== cronSecret) {
    return { valid: false, reason: 'Invalid cron secret' }
  }

  return { valid: true }
}

/**
 * @description GET handler executed by Railway Cron.
 * Processes all due backup plans and returns a summary.
 */
export async function GET(request: Request): Promise<NextResponse> {
  // 1. Validate
  const validation = validateCronRequest(request)
  if (!validation.valid) {
    return NextResponse.json(
      { error: validation.reason },
      { status: validation.reason === 'Cron secret is not configured' ? 500 : 401 },
    )
  }

  // 2. Query due plans
  const now = new Date()
  let plans: Array<{
    backupPlanId: string
    type: BackupType
    tenantId: string | null
    schedule: string
    retention: number
    createdBy: string
    nextRunAt: Date | null
    privateClaimId: string | null
  }>

  try {
    plans = await prisma.backupPlan.findMany({
      where: {
        enabled: true,
        OR: [
          { nextRunAt: { lte: now } },
          { nextRunAt: null },
        ],
      },
      select: {
        backupPlanId: true,
        type: true,
        tenantId: true,
        schedule: true,
        retention: true,
        createdBy: true,
        nextRunAt: true,
        privateClaimId: true,
      },
    })
  } catch (err) {
    console.error('[cron/backups] Error querying plans:', err)
    return NextResponse.json(
      { error: 'Failed to query backup plans' },
      { status: 500 },
    )
  }

  if (plans.length === 0) {
    return NextResponse.json({ executed: 0, failed: 0 })
  }

  // 3. Execute each plan
  let executed = 0
  let failed = 0
  let storage: ReturnType<typeof createStorage> | undefined
  const privateMode = process.env.BACKUP_STORAGE === 'private-r2'
  const errors: Array<{ planId: string; error: string }> = []

  for (const plan of plans) {
    let privateWriter: ReturnType<typeof createPrivateR2Writer> | undefined
    let privateLogId: string | undefined
    let heldClaim = false
    let privateId: string | undefined
    let privatePhase: PrivateBackupPhase = 'authorize'
    try {
      const authorizedScope = await authorizePersistedPlan(plan)
      if (!authorizedScope) {
        failed++
        errors.push({ planId: plan.backupPlanId, error: 'Plan no autorizado' })
        continue
      }

      if (plan.privateClaimId != null) {
        failed++
        errors.push({ planId: plan.backupPlanId, error: 'Private backup held for reconciliation' })
        continue
      }

      if (privateMode) {
        privateId = randomUUID()
        privatePhase = 'configure'
        if (authorizedScope.kind !== 'global' || authorizedScope.type !== 'full') {
          throw new Error('Private backup scope unavailable')
        }
        privateWriter = createPrivateR2Writer({
          mode: 'private-r2', accountId: process.env.BACKUP_R2_ACCOUNT_ID ?? '',
          bucket: process.env.BACKUP_R2_BUCKET ?? '', ageRecipient: process.env.BACKUP_AGE_RECIPIENT ?? '',
          accessKeyId: process.env.BACKUP_R2_ACCESS_KEY_ID ?? '',
          secretAccessKey: process.env.BACKUP_R2_SECRET_ACCESS_KEY ?? '',
        }, createPrivateReceiptRecorder(prisma, privateId, plan.backupPlanId))
        privatePhase = 'claim'
        heldClaim = true // an ambiguous database reply must not be retried blindly
        if (!await claimPrivatePlan(prisma, plan, privateId, now)) {
          heldClaim = false
          failed++
          errors.push({ planId: plan.backupPlanId, error: 'Private backup held or no longer due' })
          continue
        }
      } else {
        storage ??= createStorage()
      }
      privatePhase = 'log_create'
      // Create BackupLog entry first, then pass it to the engine
      const cronLog = await prisma.backupLog.create({
        data: {
          ...(privateId ? { backupLogId: privateId } : {}),
          originPlanId: plan.backupPlanId,
          type: plan.type,
          tenantId: plan.tenantId ?? undefined,
          status: 'running',
          createdBy: plan.createdBy,
        },
        select: { backupLogId: true },
      })

      let engine: BackupEngine
      if (privateMode) {
        privateLogId = cronLog.backupLogId
        if (!privateWriter) throw new Error('Private writer unavailable')
        engine = new BackupEngine({ privateWriter: privateWriter.ports, prisma,
          nativeDump: signal => dumpGlobalPostgres(process.env.DATABASE_URL ?? '', signal) })
      } else {
        if (!storage) throw new Error('Legacy writer unavailable')
        engine = new BackupEngine({ storage, prisma })
      }

      privatePhase = 'export'
      await engine.run(
        { type: plan.type, tenantId: plan.tenantId ?? undefined },
        cronLog.backupLogId,
        undefined,
        plan.createdBy,
      )

      privatePhase = 'complete'
      // Update plan: lastRunAt + calculate nextRunAt
      const nextRunAt = calculateNextRun(plan.schedule)
      if (privateMode) {
        if (!privateId) throw new Error('Private claim unavailable')
        await completePrivatePlan(prisma, plan, privateId, new Date(), nextRunAt)
        heldClaim = false
      } else {
        const updatedPlan = await prisma.backupPlan.updateMany({
          where: {
            backupPlanId: plan.backupPlanId,
            type: plan.type,
            tenantId: plan.tenantId,
            createdBy: plan.createdBy,
            enabled: true,
            privateClaimId: null,
          },
          data: { lastRunAt: new Date(), nextRunAt },
        })
        if (updatedPlan.count !== 1) throw new Error('Plan no longer authorized')
      }

      // Retention is held: current records cannot establish plan membership,
      // last verified/protected copies or confirmed physical deletion.
      // A completed backup alone is not verification of recoverability.

      executed++
    } catch (err) {
      failed++
      if (privateMode && privateLogId) {
        await prisma.backupLog.updateMany({
          where: { backupLogId: privateLogId, status: 'running' },
          data: { status: 'failed', errorMessage: 'Private backup failed', completedAt: new Date() },
        }).catch(() => { /* preserve any private object and existing completed receipt */ })
      }
      const msg = privateMode ? (heldClaim ? 'Private backup held for reconciliation' : 'Private backup failed') :
        err instanceof Error ? err.message : String(err)
      errors.push({ planId: plan.backupPlanId, error: msg })
      if (privateMode) {
        console.error('[cron/backups] Private backup diagnostic:', { attemptId: privateId ?? null, ...privateBackupDiagnostic(err, privatePhase) })
      } else console.error(`[cron/backups] Plan ${plan.backupPlanId} failed:`, msg)
    } finally {
      try { privateWriter?.close() } catch { console.error('[cron/backups] Private writer close failed') }
    }
  }

  return NextResponse.json({
    executed,
    failed,
    errors: errors.length > 0 ? errors : undefined,
    retention: { status: 'hold', reason: 'verification-required', plans: executed },
  })
}
