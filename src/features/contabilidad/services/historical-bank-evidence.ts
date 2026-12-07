import { createHash } from 'node:crypto';

export interface HistoricalBankIdentity {
  tenantId: string;
  accountId: string;
  cutoff: string;
  currency: string;
}

export interface HistoricalBankEvidenceInput extends HistoricalBankIdentity {
  amount: string;
  sources: ReadonlyArray<{ name: string; sha256: string }>;
  limitation: string;
}

/**
 * @description Construye un expediente declarado y vinculado a la identidad resuelta en servidor.
 * La huella identifica la declaración; no demuestra la autenticidad ni verifica los documentos.
 * @param {HistoricalBankIdentity} identity - Identidad obtenida de fuentes confiables del servidor.
 * @param {HistoricalBankEvidenceInput} input - Declaración y referencias de evidencia recibidas.
 * @returns Expediente normalizado y huella SHA256 determinista.
 */
export function createHistoricalBankEvidence(
  identity: HistoricalBankIdentity,
  input: HistoricalBankEvidenceInput,
) {
  const validText = (value: unknown): value is string =>
    typeof value === 'string' && value.trim().length > 0 && value === value.trim();
  if (!identity || !input || !validText(identity.tenantId) || !validText(identity.accountId)
    || typeof identity.cutoff !== 'string'
    || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(identity.cutoff)
    || Number.isNaN(Date.parse(identity.cutoff))
    || new Date(identity.cutoff).toISOString() !== identity.cutoff
    || !/^[A-Z]{3}$/.test(identity.currency)) {
    throw new Error('Identidad bancaria inválida');
  }
  for (const key of ['tenantId', 'accountId', 'cutoff', 'currency'] as const) {
    if (input[key] !== identity[key]) throw new Error('La identidad bancaria no coincide');
  }
  if (typeof input.amount !== 'string' || !/^-?\d+(?:\.\d+)?$/.test(input.amount)) {
    throw new Error('Importe decimal inválido');
  }
  const negative = input.amount.startsWith('-');
  const [integer, fraction = ''] = (negative ? input.amount.slice(1) : input.amount).split('.');
  const normalizedInteger = integer.replace(/^0+(?=\d)/, '');
  const normalizedFraction = fraction.replace(/0+$/, '');
  if (normalizedInteger.length > 16 || normalizedFraction.length > 4) {
    throw new Error('Importe fuera de decimal(20,4)');
  }
  const magnitude = normalizedInteger + (normalizedFraction ? `.${normalizedFraction}` : '');
  const amount = negative && magnitude !== '0' ? `-${magnitude}` : magnitude;
  if (!Array.isArray(input.sources) || input.sources.length === 0
    || input.sources.some((source) => !source || !validText(source.name)
      || typeof source.sha256 !== 'string' || !/^[a-fA-F0-9]{64}$/.test(source.sha256))) {
    throw new Error('Fuentes de evidencia inválidas');
  }
  if (new Set(input.sources.map((source) => source.sha256.toLowerCase())).size !== input.sources.length) {
    throw new Error('Fuentes de evidencia duplicadas');
  }
  if (typeof input.limitation !== 'string' || !input.limitation.trim()) {
    throw new Error('Se requiere una limitación explícita');
  }
  const sources = input.sources.map(({ name, sha256 }) => ({ name, sha256: sha256.toLowerCase() }))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
      || (a.sha256 < b.sha256 ? -1 : a.sha256 > b.sha256 ? 1 : 0));
  const evidence = {
    version: 1, tenantId: identity.tenantId, accountId: identity.accountId,
    cutoff: identity.cutoff, currency: identity.currency, amount, sources,
    limitation: input.limitation.trim(),
    status: 'DECLARADO' as const,
  };
  return { ...evidence, fingerprint: createHash('sha256').update(JSON.stringify(evidence)).digest('hex') };
}
