import { expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';

it('runs CRM browser verification on the exact train head with only disposable resources', () => {
  const path = '.github/workflows/crm-e2e.yml';
  const workflow = existsSync(path) ? readFileSync(path, 'utf8') : '';
  expect(workflow).toContain("branches: ['feat/crm-train/**']");
  expect(workflow).toContain("startsWith(github.head_ref, 'feat/crm-train/')");
  expect(workflow).toContain('github.event.pull_request.head.repo.full_name == github.repository');
  expect(workflow).toContain('ref: ${{ github.event.pull_request.head.sha }}');
  expect(workflow).toContain('runs-on: ubuntu-24.04');
  expect(workflow).not.toContain('runs-on: ubuntu-latest');
  expect(workflow).toContain('--health-cmd "pg_isready -U test -d tcp_test_crm"');
  expect(workflow).toContain('contents: read');
  expect(workflow).toContain('persist-credentials: false');
  expect(workflow).not.toMatch(/secrets\.|pull_request_target|workflow_dispatch|environment:|continue-on-error|contents: write/);
  const url = 'postgresql://test:test@127.0.0.1:5432/tcp_test_crm';
  expect(workflow).toContain("ALLOW_DISPOSABLE_TEST_DB: '1'");
  expect(workflow).toContain('POSTGRES_DB: tcp_test_crm');
  for (const variable of ['DATABASE_URL', 'DIRECT_URL', 'DATABASE_URL_TEST']) {
    expect(workflow).toContain(`${variable}: ${url}`);
  }
  const steps = ['pnpm install --frozen-lockfile', 'pnpm run prisma:generate',
    'pnpm exec prisma migrate deploy', 'NODE_ENV=test pnpm exec tsx prisma/seed/plans-seed.ts',
    'pnpm exec playwright install --with-deps chromium', 'pnpm exec playwright test --config playwright.crm.config.ts --workers=1'];
  let previous = -1;
  for (const step of steps) {
    const index = workflow.indexOf('run: ' + step);
    expect(index, step).toBeGreaterThan(previous);
    previous = index;
  }
});
