import { Prisma } from '@/generated/prisma/client';
import { ActionError } from '@/lib/server-actions';
import { buildFunctionalValuation } from './functional-valuation';

const SOURCE = 'purchase-posting-service';

type PurchaseOrigin = {
  monto: number; moneda: string; fecha: Date; tasaCambio?: number | null;
};

export function valuePurchaseRecognition(origin: PurchaseOrigin, functionalCurrency: string | null) {
  return buildFunctionalValuation({
    monto: origin.monto, moneda: origin.moneda, functionalCurrency, tasaCambio: origin.tasaCambio,
    fechaOperacion: origin.fecha, source: SOURCE,
  });
}

/** Freeze the original recognition evidence on its linked payable, never the mutable remainder. */
export function purchasePayableFxFields(origin: PurchaseOrigin, functionalCurrency: string | null) {
  const valuation = valuePurchaseRecognition(origin, functionalCurrency);
  const evidence = valuation.fxEvidence;
  if (valuation.sameCurrency || !evidence || valuation.montoConvertido == null || valuation.tasaCambio == null) return {};
  const rate = new Prisma.Decimal(valuation.tasaCambio);
  const functional = new Prisma.Decimal(valuation.montoConvertido);
  const exact = new Prisma.Decimal(origin.monto).mul(rate).toDecimalPlaces(4);
  if (rate.decimalPlaces() > 10 || rate.gte('10000000000') || !exact.eq(functional) ||
      functional.decimalPlaces() > 4 || functional.gte('10000000000000000')) {
    throw new ActionError('La valoración de la compra excede la precisión contable', 'VALORACION_NO_VERIFICABLE');
  }
  return {
    monedaOriginal: origin.moneda.trim().toUpperCase(),
    monedaFuncional: evidence.functionalCurrency,
    montoDeudaFuncional: functional,
    tasaCambio: rate,
    rateEffectiveAt: origin.fecha,
    fxProvenanceKind: evidence.fxProvenanceKind,
    fxProvenanceSource: evidence.fxProvenanceSource,
    fxCatalogRateId: evidence.fxCatalogRateId,
    fxEvidenceJson: { ...evidence },
    fxEvidenceFingerprint: evidence.fxEvidenceFingerprint,
    fxEvidenceVersion: evidence.fxEvidenceVersion,
  };
}

export const purchasePayableFxSelect = {
  monedaOriginal: true, monedaFuncional: true, tasaCambio: true, rateEffectiveAt: true,
  fxProvenanceKind: true, fxProvenanceSource: true, fxCatalogRateId: true,
  fxEvidenceJson: true, fxEvidenceFingerprint: true, fxEvidenceVersion: true,
} satisfies Prisma.CuentaPorPagarSelect;
type PayableEvidence = Prisma.CuentaPorPagarGetPayload<{ select: typeof purchasePayableFxSelect }>;

/** Recompute only from original document and frozen rate; require canonical evidence equality. */
export function verifiedPurchaseRecognitionRate(origin: Omit<PurchaseOrigin, 'tasaCambio'>,
  functionalCurrency: string | null, payable: PayableEvidence | null | undefined): number | null {
  if (!payable?.tasaCambio || payable.monedaOriginal !== origin.moneda.trim().toUpperCase() ||
      payable.monedaFuncional !== functionalCurrency || payable.fxProvenanceSource !== SOURCE ||
      payable.rateEffectiveAt?.getTime() !== origin.fecha.getTime() ||
      payable.fxProvenanceKind !== 'MANUAL_GOVERNED' || payable.fxCatalogRateId != null) return null;
  try {
    const rate = Number(payable.tasaCambio);
    if (!new Prisma.Decimal(rate).eq(payable.tasaCambio)) return null;
    const valuation = valuePurchaseRecognition({ ...origin, tasaCambio: rate }, functionalCurrency);
    const canonical = valuation.fxEvidence;
    const exact = new Prisma.Decimal(origin.monto).mul(payable.tasaCambio).toDecimalPlaces(4);
    const stored = payable.fxEvidenceJson;
    if (!canonical || valuation.montoConvertido == null || !exact.eq(valuation.montoConvertido) ||
        !stored || typeof stored !== 'object' || Array.isArray(stored) ||
        payable.fxEvidenceVersion !== canonical.fxEvidenceVersion ||
        payable.fxEvidenceFingerprint !== canonical.fxEvidenceFingerprint) return null;
    if (!Object.entries(canonical).every(([key, value]) => stored[key] === value)) return null;
    return rate;
  } catch {
    return null;
  }
}

/** Preserve legacy explicit rates, but don't accept an incomplete new recognition snapshot. */
export function purchaseReturnRate(origin: Omit<PurchaseOrigin, 'tasaCambio'>,
  functionalCurrency: string | null, payable: PayableEvidence | null | undefined): number | null {
  return payable?.fxProvenanceSource === SOURCE
    ? verifiedPurchaseRecognitionRate(origin, functionalCurrency, payable)
    : payable?.tasaCambio == null ? null : Number(payable.tasaCambio);
}
