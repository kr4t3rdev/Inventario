import { describe, expect, it } from 'vitest';
import { createHistoricalBankEvidence } from './historical-bank-evidence';

const identity = { tenantId: 'tenant-1', accountId: 'account-1', cutoff: '2026-12-01T00:00:00.000Z', currency: 'USD' };
const input = {
  ...identity,
  amount: '123.4500',
  sources: [{ name: 'Extracto', sha256: 'a'.repeat(64) }],
  limitation: 'Saldo reconstruido con extractos disponibles',
};

describe('createHistoricalBankEvidence', () => {
  it('normaliza el importe y produce una huella determinista como declaración sin afirmar revisión', () => {
    const result = createHistoricalBankEvidence(identity, input);
    expect(result.amount).toBe('123.45');
    expect(result.status).toBe('DECLARADO');
    expect(result.fingerprint).toMatch(/^[a-f0-9]{64}$/);
    expect(createHistoricalBankEvidence(identity, { ...input, amount: '123.45' }).fingerprint)
      .toBe(result.fingerprint);
  });

  it.each(['tenantId', 'accountId', 'cutoff', 'currency'] as const)(
    'rechaza una identidad %s distinta de la obtenida por el servidor',
    (field) => {
      expect(() => createHistoricalBankEvidence(identity, { ...input, [field]: 'otro' })).toThrow();
    },
  );

  it.each(['NaN', 'Infinity', '1e3', '', '1.2.3', ' 3', '-Infinity'])(
    'rechaza el importe inválido %s', (amount) => {
      expect(() => createHistoricalBankEvidence(identity, { ...input, amount })).toThrow();
    },
  );

  it.each(['2026-12-01', '2026-12-01T00:00:00Z', '2026-12-01T00:00:00.000+00:00', '2026-02-30T00:00:00.000Z'])(
    'rechaza corte no canónico %s', (cutoff) => {
      expect(() => createHistoricalBankEvidence({ ...identity, cutoff }, { ...input, cutoff })).toThrow();
    },
  );

  it.each(['10000000000000000', '0.00001', '-10000000000000000'])(
    'rechaza importes fuera de decimal(20,4): %s', (amount) => {
      expect(() => createHistoricalBankEvidence(identity, { ...input, amount })).toThrow();
    },
  );

  it('rechaza fuentes duplicadas por hash aunque varíe su nombre o mayúsculas', () => {
    expect(() => createHistoricalBankEvidence(identity, { ...input, sources: [
      input.sources[0], { name: 'Otro', sha256: 'A'.repeat(64) },
    ] })).toThrow();
  });

  it('exige fuentes con hash SHA256 y una limitación explícita', () => {
    expect(() => createHistoricalBankEvidence(identity, { ...input, sources: [] })).toThrow();
    expect(() => createHistoricalBankEvidence(identity, {
      ...input, sources: [{ name: 'Extracto', sha256: 'no-es-hash' }],
    })).toThrow();
    expect(() => createHistoricalBankEvidence(identity, { ...input, limitation: '  ' })).toThrow();
  });

  it('cambia la huella si cambia la evidencia', () => {
    expect(createHistoricalBankEvidence(identity, { ...input, limitation: 'Otra limitación' }).fingerprint)
      .not.toBe(createHistoricalBankEvidence(identity, input).fingerprint);
  });
});
