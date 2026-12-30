import { createHash } from 'node:crypto';

// Version 1 canonical substantive field order. CapturedAt/revision and
// internal snapshot ID are deliberately excluded from evidence identity.
const stringFields = [
  'tenantId', 'kind', 'documentId', 'saleId', 'scope', 'source', 'sourceRef',
  'originalStatus', 'originalReason', 'originalCurrency', 'componentsStatus', 'componentsReason',
  'fxStatus', 'fxReason', 'functionalCurrency', 'fxBasis', 'rateSourceRef',
];
const numberFields = ['contractVersion', 'originalScale', 'functionalScale'];
const dateFields = ['documentEffectiveAt', 'sourceRecordedAt', 'rateEffectiveAt', 'rateRecordedAt'];
const moneyFields = [
  'totalMinor', 'merchandiseSubtotalMinor', 'merchandiseNetMinor', 'combinedDiscountMinor',
  'taxMinor', 'transportMinor', 'otherNetMinor', 'rateNumerator', 'rateDenominator',
];

function decimalText(value: unknown, fractional: boolean): string | null {
  if (value === null) return null;
  const text = typeof value === 'string' ? value : value && typeof value === 'object' && 'toFixed' in value
    && typeof value.toFixed === 'function' ? value.toFixed() : null;
  if (typeof text !== 'string' || !(fractional ? /^(0|[1-9]\d*)(?:\.\d+)?$/ : /^(0|[1-9]\d*)$/).test(text)) {
    throw new RangeError('Decimal documental no canónico');
  }
  if (!fractional) return text;
  const [whole, portion = ''] = text.split('.');
  const fraction = portion.replace(/0+$/, '');
  return fraction ? whole + '.' + fraction : whole;
}

/** Recomputable from the durable row, not from ancillary unpersisted input.
 * This is an integrity comparison, not a proof of historical provenance.
 */
export function hashMoneySnapshotEvidence(row: object) {
  const source = row as Record<string, unknown>;
  const canonical: Record<string, string | number | null> = {};
  for (const key of stringFields) {
    const value = source[key];
    if (value !== null && typeof value !== 'string') throw new RangeError('Campo documental ausente');
    canonical[key] = value;
  }
  for (const key of numberFields) {
    const value = source[key];
    if (value !== null && (typeof value !== 'number' || !Number.isSafeInteger(value))) throw new RangeError('Escala documental inválida');
    canonical[key] = value;
  }
  for (const key of dateFields) {
    const value = source[key];
    if (value !== null && (!(value instanceof Date) || !Number.isFinite(value.getTime()))) throw new RangeError('Fecha documental inválida');
    canonical[key] = value === null ? null : value.toISOString();
  }
  for (const key of moneyFields) canonical[key] = decimalText(source[key], false);
  canonical.rateDecimal = decimalText(source.rateDecimal, true);
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

export function verifyMoneySnapshotFingerprint(row: object) {
  try {
    return (row as { evidenceFingerprint?: unknown }).evidenceFingerprint === hashMoneySnapshotEvidence(row);
  } catch {
    return false;
  }
}
