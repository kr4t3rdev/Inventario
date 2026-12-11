import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

it('mantiene el comando standalone como alias del sincronizador seguro', () => {
  const source = readFileSync('scripts/sync-plan-features-standalone.ts', 'utf8');
  expect(source).toContain("from './sync-plan-features'");
  expect(source).not.toContain('new PrismaClient');
  expect(source).not.toContain('const PLAN_BASICO_FEATURES');
});
