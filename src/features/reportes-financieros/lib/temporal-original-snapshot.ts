import { createHash } from 'node:crypto';
import { decomposeDocumentarySale } from './temporal-document-components';

export interface OriginalSnapshotInput {
  tenantId: string;
  kind: 'SALE' | 'RETURN';
  id: string;
  saleId: string;
  documentEffectiveAt: Date;
  capturedAt: Date;
  sourceRecordedAt: Date | null;
  source: 'WRITER_DOCUMENT_SNAPSHOT_V1' | 'HISTORICAL_VERSIONED_DOCUMENT_EVIDENCE_V1'
    | 'LEGACY_RETURN_EXPLICIT_MINOR_V1' | 'UNRESOLVED' | 'CONFLICT';
  sourceRef: string | null;
  scope: 'PRODUCT_ONLY' | 'MIXED' | 'UNVERIFIED';
  currency: string | null;
  scale: number | null;
  totalMinor: string | null;
  merchandiseSubtotalMinor: string | null;
  combinedDiscountMinor: string | null;
  taxMinor: string | null;
  transportMinor: string | null;
}

const canonical = (value: string | null) => Boolean(value && value.trim() === value);
const validInstant = (value: Date | null): value is Date => value !== null && Number.isFinite(value.getTime());
const exactAmount = (value: string | null) => value !== null && /^(0|[1-9]\d{0,37})$/.test(value) ? value : null;
const validScale = (value: number | null): value is number =>
  value !== null && Number.isInteger(value) && value >= 0 && value <= 18;
type OriginalStatus = 'ACCREDITED' | 'NOT_AVAILABLE' | 'CONFLICT';

function originalIssue(input: OriginalSnapshotInput): { status: OriginalStatus; reason: string | null } {
  const { source, sourceRef, sourceRecordedAt, capturedAt, kind, currency, scale, totalMinor } = input;
  if (source === 'CONFLICT') return { status: 'CONFLICT', reason: 'SOURCE_CONFLICT' };
  if (source === 'UNRESOLVED' || !sourceRef || sourceRecordedAt === null
    || currency === null || scale === null || totalMinor === null) {
    return { status: 'NOT_AVAILABLE', reason: 'MISSING_ORIGINAL_EVIDENCE' };
  }
  if (!canonical(sourceRef) || !validInstant(sourceRecordedAt) || sourceRecordedAt > capturedAt
    || !canonical(currency) || !validScale(scale) || exactAmount(totalMinor) === null
    || (source === 'LEGACY_RETURN_EXPLICIT_MINOR_V1' && (kind !== 'RETURN' || scale !== 2))) {
    return { status: 'CONFLICT', reason: 'INCONSISTENT_ORIGINAL_EVIDENCE' };
  }
  return { status: 'ACCREDITED', reason: null };
}

/** Build a versioned immutable original-document evidence payload.
 * The caller is responsible for actual source attestation; this is not
 * an inference from a stored sale total, current currency or payment.
 */
export function buildDocumentaryOriginalSnapshot(input: OriginalSnapshotInput) {
  const { tenantId, kind, id, saleId, scope, source, sourceRef } = input;
  if (!canonical(tenantId) || !canonical(id) || !canonical(saleId) || (kind === 'SALE' && id !== saleId)
    || !validInstant(input.documentEffectiveAt) || !validInstant(input.capturedAt)
    || input.capturedAt < input.documentEffectiveAt) {
    throw new RangeError('Identidad o cronología documental inválida');
  }
  const issue = originalIssue(input);
  const accredited = issue.status === 'ACCREDITED';
  const original = { ...issue, currency: accredited ? input.currency : null,
    scale: accredited ? input.scale : null, totalMinor: accredited ? input.totalMinor : null };
  const documentaryComponents = {
    currency: original.currency, totalMinor: original.totalMinor,
    scope: kind === 'SALE' && scope === 'PRODUCT_ONLY' ? 'PRODUCT_ONLY' as const : 'MIXED_OR_UNVERIFIED' as const,
    merchandiseSubtotalMinor: exactAmount(input.merchandiseSubtotalMinor),
    combinedDiscountMinor: exactAmount(input.combinedDiscountMinor),
    taxMinor: exactAmount(input.taxMinor), transportMinor: exactAmount(input.transportMinor),
  };
  const components = decomposeDocumentarySale(documentaryComponents).breakdown;
  const substantive = {
    contractVersion: 1, tenantId, kind, id, saleId, scope, source, sourceRef,
    documentEffectiveAt: input.documentEffectiveAt.toISOString(),
    sourceRecordedAt: validInstant(input.sourceRecordedAt) ? input.sourceRecordedAt.toISOString() : null,
    original, documentaryComponents, components,
  };
  const evidenceFingerprint = createHash('sha256').update(JSON.stringify(substantive)).digest('hex');
  // Repeated capture of the identical substantive evidence does not create
  // a different identity; persistence retains the first actual capture.
  return { ...substantive, capturedAt: input.capturedAt.toISOString(), evidenceFingerprint };
}
