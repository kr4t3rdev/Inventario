// @vitest-environment node
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const legacyOperationalScripts = [
  'verify-authenticated-flow-production.ts',
  'exercise-cash-debt-liquidation-production.ts',
  'open-accounting-period-production.ts',
];

describe('scripts históricos de autenticación operativa', () => {
  it.each(legacyOperationalScripts)('%s no emite ni persiste sesiones legacy', (name) => {
    const source = readFileSync(new URL(`../${name}`, import.meta.url), 'utf8');
    expect(source).not.toMatch(/jsonwebtoken|jwt\.sign|userSession\.create|OPS_AUTH_TOKEN/);
  });
});
