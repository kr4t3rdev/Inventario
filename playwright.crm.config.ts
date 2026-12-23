import { defineConfig, devices } from '@playwright/test';
import { existsSync } from 'node:fs';
import { crmE2eEnvironment } from './scripts/ci/crm-e2e-config.cjs';

const { port, baseURL } = crmE2eEnvironment(process.env);
for (const path of ['.env', '.env.local', '.env.development', '.env.development.local',
  '.env.test', '.env.test.local', '.env.production', '.env.production.local', 'prisma/.env']) {
  if (existsSync(path)) throw new Error('Run CRM E2E from an isolated checkout without environment files.');
}
process.env.E2E_CRM_FIXTURES = '1';
// Flags solo en el proceso E2E guardado por base desechable y ausencia de .env.
process.env.CRM_CASHBACK_PUNTOS_ENABLED = 'true';
process.env.CRM_LOYALTY_OUTBOX_ENABLED = 'true';

export default defineConfig({
  testDir: './e2e-crm',
  timeout: 300_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  forbidOnly: true,
  globalSetup: './e2e/global-setup.cjs',
  globalTeardown: './e2e/global-teardown.cjs',
  reporter: [['list']],
  use: { baseURL, trace: 'retain-on-failure', screenshot: 'only-on-failure' },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    command: `node ./node_modules/next/dist/bin/next dev --hostname 127.0.0.1 --port ${port}`,
    url: baseURL, reuseExistingServer: false, timeout: 240_000,
  },
});
