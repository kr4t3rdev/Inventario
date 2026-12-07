import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import prisma from '@/lib/prisma';
import type { AuthenticatedUser } from '@/lib/auth-middleware';
import { requirePermission, requireTenant } from '@/lib/services/tenant-scope';
import { acquireAccountingTenantLock } from './accounting-tenant-lock-service';
import { createHistoricalBankEvidence, type HistoricalBankEvidenceInput } from './historical-bank-evidence';

interface HistoricalBankDraftInput {
  periodId: string;
  evidence: HistoricalBankEvidenceInput;
  zone: string;
  reason: string;
}

const textField = z.string().trim().min(1).max(200);
const inputSchema = z.object({
  periodId: textField,
  zone: textField,
  reason: z.string().trim().min(1).max(2000),
  evidence: z.object({
    tenantId: textField, accountId: textField, cutoff: z.string().max(30),
    currency: z.string().length(3), amount: z.string().max(32),
    sources: z.array(z.object({ name: textField, sha256: z.string().length(64) }).strict()).min(1).max(100),
    limitation: z.string().trim().min(1).max(2000),
  }).strict(),
}).strict();

/**
 * @description Registra una declaración pendiente e inmutable; sus fuentes no quedan autenticadas.
 * El usuario debe proceder de autenticación del servidor, nunca del cuerpo de la solicitud.
 * @param {AuthenticatedUser} user - Identidad autenticada y autorizada por el servidor.
 * @param {HistoricalBankDraftInput} input - Período y declaración a contrastar con el servidor.
 * @returns Identificador y declaración normalizada, sin aprobación ni consumo.
 */
export async function createHistoricalBankDraft(user: AuthenticatedUser, input: HistoricalBankDraftInput) {
  input = inputSchema.parse(input);
  const tenantId = requireTenant(user);
  requirePermission(user, 'financiero.apertura.aprobar', 'registrar evidencia bancaria histórica');
  if (!user.userId?.trim() || !input?.periodId?.trim() || !input.reason?.trim()) {
    throw new Error('Contexto o motivo inválido');
  }

  return prisma.$transaction(async (tx) => {
    await acquireAccountingTenantLock(tx, tenantId);
    const [period, tenant, account, policy] = await Promise.all([
      tx.periodoContable.findFirst({ where: { periodoId: input.periodId, tenantId, estado: 'APROBADO' }, select: { fechaInicio: true, fechaFin: true, tipo: true } }),
      tx.tenant.findUnique({ where: { tenantId }, select: { contabilidadTimezone: true } }),
      tx.cuentaBancaria.findFirst({
        where: { tenantId, cuentaId: input.evidence?.accountId },
        select: { cuentaId: true, moneda: true, createdAt: true, cuentaContableInicialId: true,
          cuentaContableInicial: { select: { tipo: true, naturaleza: true, activa: true, aceptaMovimiento: true } } },
      }),
      tx.tenantAccountingPolicy.findUnique({ where: { tenantId }, select: { functionalCurrencyCode: true } }),
    ]);
    if (!period || !tenant || !account?.cuentaContableInicialId ||
      !tenant.contabilidadTimezone || input.zone !== tenant.contabilidadTimezone ||
      !policy || policy.functionalCurrencyCode !== account.moneda) {
      throw new Error('Identidad o período bancario inválido');
    }
    const ledgerId = account.cuentaContableInicialId;
    const [accounts, role] = await Promise.all([
      tx.cuentaBancaria.findMany({ where: { tenantId, cuentaContableInicialId: ledgerId }, take: 2, select: { cuentaId: true } }),
      tx.cuentaRolTenant.findFirst({ where: { tenantId, cuentaId: ledgerId }, select: { cuentaRolId: true } }),
    ]);
    const ledger = account.cuentaContableInicial;
    if (accounts.length !== 1 || accounts[0].cuentaId !== account.cuentaId || role ||
      ledger?.tipo !== 'ACTIVO' || ledger.naturaleza !== 'DEUDORA' ||
      !ledger.activa || !ledger.aceptaMovimiento) {
      throw new Error('Vínculo bancario no exclusivo o no verificable en el libro mayor');
    }
    // La apertura mensual usa límites UTC; no representa medianoche local de la zona contable.
    // Admite fin al inicio o al último milisegundo del último día.
    const start = period.fechaInicio;
    const end = period.fechaFin;
    const lastDay = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 0));
    const cutoff = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 1));
    if (period.tipo !== 'MENSUAL' || start.getTime() !== Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), 1) ||
      (end.getTime() !== lastDay.getTime() && end.getTime() !== cutoff.getTime() - 1) ||
      cutoff.getTime() > Date.now() || account.createdAt.getTime() >= cutoff.getTime()) {
      throw new Error('Corte mensual o antigüedad de cuenta inválidos');
    }
    try { new Intl.DateTimeFormat('es', { timeZone: tenant.contabilidadTimezone }); }
    catch { throw new Error('Zona contable inválida'); }
    const evidence = createHistoricalBankEvidence({
      tenantId, accountId: account.cuentaId, currency: account.moneda, cutoff: cutoff.toISOString(),
    }, input.evidence);
    const id = randomUUID();
    const context = {
      version: 1, periodId: input.periodId, ledgerId, zone: tenant.contabilidadTimezone,
      reason: input.reason, actorId: user.userId, evidence,
    };
    const declarationHash = createHash('sha256').update(JSON.stringify(context)).digest('hex');
    const document = JSON.stringify({ ...evidence, context, declarationHash });
    await tx.$executeRaw`
      INSERT INTO "expedientes_recuperacion_bancaria"
        ("expedienteId", "tenantId", "periodoOrigenId", "cuentaId", "cuentaContableId", "moneda", "corteExclusivo",
         "zonaContable", "saldoPropuesto", "evidencia", "hashFuentes", "versionCalculo", "motivo",
         "limitaciones", "creadoPor", "estadoInicial")
      VALUES (${id}, ${tenantId}, ${input.periodId}, ${account.cuentaId}, ${ledgerId}, ${account.moneda}, ${cutoff},
         ${tenant.contabilidadTimezone}, ${evidence.amount}::decimal, ${document}::jsonb,
         ${evidence.fingerprint}, ${'declaracion-v1'}, ${input.reason.trim()}, ${evidence.limitation},
         ${user.userId}, ${'PENDIENTE'})
    `;
    return { id, status: 'PENDIENTE' as const, evidence, declarationHash };
  });
}
