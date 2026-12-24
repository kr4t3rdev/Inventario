import { Prisma } from '@/generated/prisma/client';
import { ActionError } from '@/lib/server-actions';

export interface TreasuryPostingEvidence {
  version: 1;
  functionalCurrency: string;
  medium: 'CAJA' | 'BANCOS';
  linkedLedgerId: string | null;
}

/** Read only a complete persisted snapshot. Historical nulls are not inferred. */
export function readTreasuryPostingEvidence(value: unknown): TreasuryPostingEvidence | null {
  if (!value || typeof value !== 'object') return null;
  const data = value as Record<string, unknown>;
  if (data.version !== 1 || typeof data.functionalCurrency !== 'string' ||
      !/^[A-Z]{3,8}$/.test(data.functionalCurrency) ||
      (data.medium !== 'CAJA' && data.medium !== 'BANCOS') ||
      (data.linkedLedgerId !== null && (typeof data.linkedLedgerId !== 'string' || !data.linkedLedgerId))) return null;
  return { version: 1, functionalCurrency: data.functionalCurrency, medium: data.medium, linkedLedgerId: data.linkedLedgerId as string | null };
}

/** Persist one valuation and treasury identity in the same transaction as the source. */
export async function resolveTreasuryPostingEvidence(tx: Pick<Prisma.TransactionClient, 'tenantAccountingPolicy' | 'cuentaRolTenant'>, input: {
  tenantId: string;
  account: { tipoCuenta: string; cuentaContableInicialId: string | null };
  currency: string;
  amount: Prisma.Decimal;
  rate?: number | null;
}) {
  const policy = await tx.tenantAccountingPolicy.findUnique({
    where: { tenantId: input.tenantId }, select: { functionalCurrencyCode: true },
  });
  const functionalCurrency = policy?.functionalCurrencyCode.trim().toUpperCase();
  if (!functionalCurrency) throw new ActionError('Falta la moneda funcional de la empresa', 'MONEDA_FUNCIONAL_INCONSISTENTE');
  const same = input.currency === functionalCurrency;
  if (same && input.rate != null && !new Prisma.Decimal(input.rate).eq(1)) {
    throw new ActionError('La tasa en moneda funcional debe ser uno', 'VALIDATION_ERROR');
  }
  if (!same && (input.rate == null || !Number.isFinite(input.rate) || input.rate <= 0)) {
    throw new ActionError('La operación requiere una tasa hacia la moneda funcional', 'FX_EVIDENCE_REQUIRED');
  }
  const tasaCambio = new Prisma.Decimal(same ? 1 : input.rate!);
  const montoConvertido = input.amount.mul(tasaCambio).toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP);
  if (montoConvertido.lte(0)) throw new ActionError('La valoración funcional debe ser positiva', 'VALIDATION_ERROR');
  const medium = input.account.tipoCuenta === 'EFECTIVO' ? 'CAJA' : 'BANCOS';
  const linkedLedgerId = input.account.cuentaContableInicialId ?? null;
  if (medium === 'CAJA' && linkedLedgerId) {
    const cashRole = await tx.cuentaRolTenant.findUnique({
      where: { tenantId_rol: { tenantId: input.tenantId, rol: 'CAJA_PRINCIPAL' } }, select: { cuentaId: true },
    });
    if (cashRole?.cuentaId !== linkedLedgerId) throw new ActionError('La cuenta de efectivo no corresponde al rol de caja', 'CUENTA_SIN_MAPEAR');
  }
  return { tasaCambio, montoConvertido, evidence: { version: 1, functionalCurrency, medium, linkedLedgerId } satisfies TreasuryPostingEvidence };
}
