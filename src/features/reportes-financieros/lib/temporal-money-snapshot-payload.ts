import { hashMoneySnapshotEvidence } from './temporal-money-snapshot-fingerprint';
import type { buildDocumentaryOriginalSnapshot } from './temporal-original-snapshot';
import { projectDocumentaryRateRecord, type DocumentaryRateRecord } from './temporal-document-rate-record';

type OriginalSnapshot = ReturnType<typeof buildDocumentaryOriginalSnapshot>;

const canonicalCurrency = (value: string | null) => value && value.trim() === value ? value : null;
function canonicalDecimal(value: string) {
  const [whole, fraction = ''] = value.split('.');
  const rest = fraction.replace(/0+$/, '');
  return rest ? whole + '.' + rest : whole;
}
const noRate = { rateDecimal: null, rateNumerator: null, rateDenominator: null,
  rateEffectiveAt: null, rateRecordedAt: null, rateSourceRef: null };
function fxPayload(snapshot: OriginalSnapshot, currency: string | null, rate: DocumentaryRateRecord | null) {
  const functionalCurrency = canonicalCurrency(currency);
  const policy = { functionalCurrency, functionalScale: functionalCurrency ? 4 : null };
  const unavailable = (fxStatus: 'NOT_AVAILABLE' | 'CONFLICT', fxReason: string) =>
    ({ ...policy, ...noRate, fxStatus, fxReason, fxBasis: null });
  const originalCurrency = snapshot.original.currency;
  if (snapshot.original.status !== 'ACCREDITED' || !originalCurrency || !functionalCurrency) {
    return unavailable('NOT_AVAILABLE', 'MISSING_DOCUMENTARY_CURRENCY_OR_POLICY');
  }
  if (originalCurrency === functionalCurrency) {
    return { ...policy, ...noRate, fxStatus: 'ACCREDITED' as const, fxReason: null, fxBasis: 'SAME_CURRENCY' };
  }
  if (rate && rate.capturedAt.getTime() !== new Date(snapshot.capturedAt).getTime()) {
    return unavailable('CONFLICT', 'RATE_CAPTURE_MISMATCH');
  }
  const projected = projectDocumentaryRateRecord({
    kind: snapshot.kind, id: snapshot.id, originalCurrency, functionalCurrency,
    documentEffectiveAt: new Date(snapshot.documentEffectiveAt),
  }, rate);
  if (!projected.evidence || !rate) {
    return unavailable(projected.status === 'CONFLICT' ? 'CONFLICT' : 'NOT_AVAILABLE',
      projected.reason ?? 'DOCUMENTARY_RATE_NOT_ATTESTED');
  }
  const { rateNumerator, rateDenominator, rateEffectiveAt, evidenceRef } = projected.evidence;
  return { ...policy, fxStatus: 'ACCREDITED' as const, fxReason: null, fxBasis: 'DOCUMENTARY_RATE',
    rateDecimal: canonicalDecimal(rate.rateDecimal), rateNumerator, rateDenominator,
    rateEffectiveAt, rateRecordedAt: projected.rateRecordedAt, rateSourceRef: evidenceRef };
}

/** Initial persistence payload from already-attested original/rate sources.
 * Fingerprint covers durable substantive fields, excluding revision and
 * actual capture time so an identical replay preserves the first capture.
 */
export function buildMoneySnapshotPayload(snapshot: OriginalSnapshot, functionalCurrency: string | null, rate: DocumentaryRateRecord | null) {
  const { tenantId, kind, id: documentId, saleId, contractVersion, scope, source, sourceRef, original, components } = snapshot;
  const verified = components.status === 'VERIFIED';
  const evidence = {
    tenantId, kind, documentId, saleId, contractVersion, scope, source, sourceRef,
    documentEffectiveAt: new Date(snapshot.documentEffectiveAt),
    sourceRecordedAt: snapshot.sourceRecordedAt ? new Date(snapshot.sourceRecordedAt) : null,
    originalStatus: original.status, originalReason: original.reason,
    originalCurrency: original.currency, originalScale: original.scale, totalMinor: original.totalMinor,
    componentsStatus: verified ? 'ACCREDITED' : components.status === 'INCONSISTENT' ? 'CONFLICT' : 'NOT_AVAILABLE',
    componentsReason: verified ? null : components.reason,
    merchandiseSubtotalMinor: verified ? snapshot.documentaryComponents.merchandiseSubtotalMinor : null,
    merchandiseNetMinor: verified ? components.merchandiseNetMinor : null,
    combinedDiscountMinor: verified ? components.discountMinor : null,
    taxMinor: verified ? components.taxMinor : null, transportMinor: verified ? components.transportMinor : null,
    otherNetMinor: verified ? '0' : null,
    ...fxPayload(snapshot, functionalCurrency, rate),
  };
  const evidenceFingerprint = hashMoneySnapshotEvidence(evidence);
  return { ...evidence, revision: 1, supersedesId: null, supersedesRevision: null,
    capturedAt: new Date(snapshot.capturedAt), evidenceFingerprint };
}
