import type { DocumentaryRateEvidence } from './temporal-document-fx';

interface EventIdentity {
  kind: 'SALE' | 'RETURN';
  id: string;
  originalCurrency: string;
  functionalCurrency: string;
  documentEffectiveAt: Date;
}

/** Structurally verified snapshot input. Its persistence/provenance must
 * be established by the writer or historical reconciliation, not this
 * arithmetic adapter. A bare catalog lookup is not historical evidence.
 */
export interface DocumentaryRateRecord {
  source: 'DOCUMENTARY_FX_SNAPSHOT_V1' | 'PAYMENT_RECONCILIATION' | 'CURRENT_CATALOG' | 'UNRESOLVED';
  documentKind: 'SALE' | 'RETURN';
  documentId: string;
  originalCurrency: string;
  functionalCurrency: string;
  rateDecimal: string;
  rateEffectiveAt: Date | null;
  rateRecordedAt: Date | null;
  capturedAt: Date;
  rateSourceRef: string;
}

const canonical = (value: string) => Boolean(value && value.trim() === value);
const validInstant = (date: Date | null): date is Date => date !== null && Number.isFinite(date.getTime());
const decimalPattern = /^(0|[1-9]\d{0,34})(?:\.(\d{1,30}))?$/;

function exactRate(value: string) {
  // TasaCambio.tasa is Decimal(65,30); no exponent, rounding or Number.
  const parts = decimalPattern.exec(value);
  if (!parts) return null;
  const fraction = parts[2] ?? '';
  const numerator = BigInt(parts[1] + fraction);
  if (numerator <= BigInt(0)) return null;
  const denominator = BigInt('1' + '0'.repeat(fraction.length));
  let a = numerator;
  let b = denominator;
  while (b !== BigInt(0)) [a, b] = [b, a % b];
  return { rateNumerator: String(numerator / a), rateDenominator: String(denominator / a) };
}

function unavailable(status: 'NOT_AVAILABLE' | 'CONFLICT', reason: string) {
  return { status, reason, evidence: null, rateRecordedAt: null, capturedAt: null };
}

/** Accepts only documented exact rates available when the operation occurred.
 * Later capture is allowed, later effective/recorded rate is not. This does
 * not prove documentary origin or recover a historical rate from the catalog.
 */
export function projectDocumentaryRateRecord(event: EventIdentity, row: DocumentaryRateRecord | null) {
  if (!row || row.source !== 'DOCUMENTARY_FX_SNAPSHOT_V1') {
    return unavailable('NOT_AVAILABLE', 'DOCUMENTARY_RATE_NOT_ATTESTED');
  }
  if (!canonical(event.id) || !canonical(event.originalCurrency) || !canonical(event.functionalCurrency)
    || row.documentKind !== event.kind || row.documentId !== event.id
    || row.originalCurrency !== event.originalCurrency || row.functionalCurrency !== event.functionalCurrency
    || !canonical(row.rateSourceRef)) {
    return unavailable('CONFLICT', 'DOCUMENTARY_RATE_IDENTITY_MISMATCH');
  }
  if (!validInstant(event.documentEffectiveAt) || !validInstant(row.capturedAt)
    || row.capturedAt < event.documentEffectiveAt) {
    return unavailable('CONFLICT', 'INVALID_CAPTURE_CHRONOLOGY');
  }
  if (!validInstant(row.rateEffectiveAt) || !validInstant(row.rateRecordedAt)
    || row.rateEffectiveAt > event.documentEffectiveAt || row.rateRecordedAt > event.documentEffectiveAt) {
    return unavailable('NOT_AVAILABLE', 'RATE_NOT_AVAILABLE_AT_DOCUMENT');
  }
  const rate = exactRate(row.rateDecimal);
  if (!rate) return unavailable('CONFLICT', 'INVALID_EXACT_RATE');
  const evidence: DocumentaryRateEvidence = {
    provenance: 'VERIFIED_DOCUMENTARY_HISTORICAL',
    documentKind: event.kind, documentId: event.id,
    originalCurrency: event.originalCurrency, functionalCurrency: event.functionalCurrency,
    ...rate, rateEffectiveAt: row.rateEffectiveAt, evidenceRef: row.rateSourceRef,
  };
  return { status: 'ACCREDITED' as const, reason: null, evidence,
    rateRecordedAt: row.rateRecordedAt, capturedAt: row.capturedAt };
}
