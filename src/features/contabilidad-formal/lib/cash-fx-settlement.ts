import { Prisma } from '@/generated/prisma/client';
import { verifyAppliedFxEvidence } from '@/features/contabilidad/domain/fx-evidence';
import { ActionError } from '@/lib/server-actions';

const D = Prisma.Decimal;
const rounded = (value: Prisma.Decimal) => value.toDecimalPlaces(4, D.ROUND_HALF_UP);

export type CashFxSettlement = {
  version: 1; carryingRate: string; originFingerprint: string | null;
  principalCarrying: string; differenceFx: string;
};

type Account = {
  montoDeuda: Prisma.Decimal; montoPagado: Prisma.Decimal;
  montoDeudaFuncional: Prisma.Decimal | null; montoPagadoFuncional: Prisma.Decimal | null;
  tasaCambio: Prisma.Decimal | null;
  rateEffectiveAt: Date | null; fxProvenanceKind: string | null;
  fxProvenanceSource: string | null; fxCatalogRateId: string | null;
  fxEvidenceFingerprint: string | null; fxEvidenceVersion: number | null;
};

function invalid(): never {
  throw new ActionError('La base histórica de la obligación no es verificable; requiere conciliación', 'FX_EVIDENCE_REQUIRED');
}

/** The auxiliary obligation retains original-rate carrying amounts; interest is
 * recognized by the formal ledger at collection/payment, not as a prior FX asset. */
export function calculateCashFxSettlement(input: {
  kind: 'loan' | 'debt'; account: Account; originalCurrency: string; functionalCurrency: string;
  capital: Prisma.Decimal; principalBefore: Prisma.Decimal;
  principalAfter: Prisma.Decimal; principalCash: Prisma.Decimal;
  totalAfter: Prisma.Decimal; paidAfter: Prisma.Decimal;
}) {
  const { account } = input;
  const same = input.originalCurrency === input.functionalCurrency;
  const rate = same ? new D(1) : account.tasaCambio == null ? null : new D(account.tasaCambio);
  if (!rate?.isFinite() || !rate.gt(0) || account.montoDeudaFuncional == null || account.montoPagadoFuncional == null) invalid();
  const value = (nominal: Prisma.Decimal) => rounded(new D(nominal).mul(rate));
  // Do not silently restate historical inconsistent rows or payments.
  if (!value(account.montoDeuda).eq(account.montoDeudaFuncional) ||
      !value(account.montoPagado).eq(account.montoPagadoFuncional)) invalid();
  if (input.paidAfter.gt(input.totalAfter)) invalid();
  const principalCarrying = value(input.principalBefore).minus(value(input.principalAfter));
  const delta = input.principalCash.minus(principalCarrying).mul(input.kind === 'loan' ? 1 : -1);
  if (!same && !delta.isZero()) {
    const capital = new D(input.capital);
    if (!capital.isFinite() || !capital.gt(0) || !verifyAppliedFxEvidence({
      originalAmount: capital.toNumber(), originalCurrency: input.originalCurrency,
      functionalCurrency: input.functionalCurrency, convertedAmount: value(capital).toNumber(),
      exchangeRate: rate.toNumber(), rateEffectiveAt: account.rateEffectiveAt,
      fxProvenanceKind: account.fxProvenanceKind, fxProvenanceSource: account.fxProvenanceSource,
      fxCatalogRateId: account.fxCatalogRateId, fxEvidenceFingerprint: account.fxEvidenceFingerprint,
      fxEvidenceVersion: account.fxEvidenceVersion,
    })) invalid();
  }
  const settlement: CashFxSettlement | undefined = same ? undefined : {
    version: 1, carryingRate: rate.toFixed(10), originFingerprint: account.fxEvidenceFingerprint ?? null,
    principalCarrying: principalCarrying.toFixed(4), differenceFx: delta.toFixed(4),
  };
  return { total: value(input.totalAfter), paid: value(input.paidAfter), settlement };
}

export function readCashFxSettlement(json: Prisma.JsonValue | null) {
  if (json == null || typeof json !== 'object' || Array.isArray(json) || !('cashSettlement' in json)) return undefined;
  const value = json.cashSettlement;
  if (!value || typeof value !== 'object' || Array.isArray(value) || value.version !== 1 ||
      typeof value.carryingRate !== 'string' || typeof value.principalCarrying !== 'string' ||
      typeof value.differenceFx !== 'string' || (value.originFingerprint !== null && typeof value.originFingerprint !== 'string')) return null;
  try {
    const rate = new D(value.carryingRate), carrying = new D(value.principalCarrying), diff = new D(value.differenceFx);
    if (!rate.isFinite() || !rate.gt(0) || rate.toFixed(10) !== value.carryingRate ||
      !carrying.isFinite() || carrying.lt(0) || carrying.toFixed(4) !== value.principalCarrying ||
      !diff.isFinite() || diff.toFixed(4) !== value.differenceFx || (!diff.isZero() && !value.originFingerprint)) return null;
    return { version: 1, carryingRate: value.carryingRate, originFingerprint: value.originFingerprint,
      principalCarrying: value.principalCarrying, differenceFx: value.differenceFx } satisfies CashFxSettlement;
  } catch { return null; }
}

export function verifyCashFxSettlement(value: CashFxSettlement, kind: 'loan' | 'debt',
  allocation: { principalBefore: Prisma.Decimal; principalAfter: Prisma.Decimal; principalAllocated: Prisma.Decimal; principalFunctional: Prisma.Decimal }) {
  const rate = new D(value.carryingRate);
  const carrying = rounded(allocation.principalBefore.mul(rate)).minus(rounded(allocation.principalAfter.mul(rate)));
  return allocation.principalBefore.minus(allocation.principalAllocated).eq(allocation.principalAfter) &&
    carrying.eq(value.principalCarrying) &&
    allocation.principalFunctional.minus(carrying).mul(kind === 'loan' ? 1 : -1).eq(value.differenceFx);
}
