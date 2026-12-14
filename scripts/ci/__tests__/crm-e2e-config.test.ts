import { expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

it('requires an explicit disposable database and isolated port for CRM browser tests', async () => {
  const safe = 'postgresql://test@127.0.0.1:5433/tcp_test_crm';
  const { crmE2eEnvironment } = await import('../crm-e2e-config.cjs');
  const env = { ALLOW_DISPOSABLE_TEST_DB: '1', DATABASE_URL: safe, DATABASE_URL_TEST: safe, E2E_CRM_PORT: '38123' };
  expect(crmE2eEnvironment(env)).toEqual({ port: 38123, baseURL: 'http://127.0.0.1:38123' });
  for (const changes of [
    { E2E_CRM_PORT: '' }, { E2E_CRM_PORT: '3001;echo unsafe' }, { E2E_CRM_PORT: '3001' },
    { E2E_CRM_PORT: '65536' }, { DATABASE_URL: 'postgresql://remote.invalid/prod' },
    { ALLOW_DISPOSABLE_TEST_DB: '' }, { NODE_ENV: 'production' },
  ]) expect(() => crmE2eEnvironment({ ...env, ...changes })).toThrow();
  const config = readFileSync('playwright.crm.config.ts', 'utf8');
  expect(config).toContain('reuseExistingServer: false');
  expect(config).toContain("testDir: './e2e-crm'");
  expect(config).toContain("globalTeardown: './e2e/global-teardown.cjs'");
  expect(config).toContain('existsSync(path)');
  expect(config).toContain('retries: 0');
  const allow = config.indexOf("process.env.CRM_CASHBACK_PUNTOS_ENABLED = 'true'");
  const outbox = config.indexOf("process.env.CRM_LOYALTY_OUTBOX_ENABLED = 'true'");
  expect(allow).toBeGreaterThan(config.indexOf('existsSync(path)'));
  expect(outbox).toBeGreaterThan(config.indexOf('existsSync(path)'));
});
