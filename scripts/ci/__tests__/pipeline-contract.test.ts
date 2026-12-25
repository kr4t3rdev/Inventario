import { expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const read = (path: string) => readFileSync(path, 'utf8');

const workflowJob = (workflow: string, jobName: string) => {
  const lines = workflow.split('\n');
  const start = lines.findIndex(line => line === `  ${jobName}:`);
  expect(start, `expected ${jobName} job to exist`).toBeGreaterThanOrEqual(0);
  const end = lines.findIndex(
    (line, index) => index > start && /^  [\w-]+:$/.test(line),
  );
  return lines.slice(start, end === -1 ? undefined : end).join('\n');
};

it('runs independent checks, gates build and rejects skipped dependencies', () => {
  const ci = read('.github/workflows/ci.yml');
  expect(ci).toContain("branches: [main, 'codex/**']");
  expect(ci).not.toContain('needs: [lint, typecheck]');
  expect(ci).toContain('uses: ./.github/workflows/integration.yml');
  expect(ci).toContain(
    'needs: [lint, typecheck, test, coverage, integration, build]',
  );
  expect(ci).toContain('required-checks:');
  expect(ci).toContain('if: always()');
  expect(ci).toContain('node scripts/ci/required-checks.mjs');
  expect(ci).not.toContain('post-deploy-smoke:');
  expect(ci).not.toContain('REQUIRE_POST_DEPLOY_SMOKE:');
  expect(ci).not.toMatch(/secrets\.|pull_request_target/);
});
it('keeps exact-deployment smoke manual, pinned and strict', () => {
  const smoke = read('.github/workflows/e2e-prod.yml');
  const trigger = smoke.split('\n\npermissions:')[0];
  const job = workflowJob(smoke, 'e2e-prod');
  const productionTest = read('tests/smoke/production.spec.ts');
  const triggerNames = trigger.match(/^  [\w-]+:\s*$/gm) ?? [];

  expect(triggerNames).toEqual(['  workflow_dispatch:']);
  expect(job).toContain('runs-on: ubuntu-24.04');
  expect(smoke).toContain("default: 'https://financemdm.kr4t3rdev.xyz'");
  expect(smoke).toContain('expected_sha:');
  expect(smoke).toContain('required: true');
  expect(smoke).toContain('EXPECTED_DEPLOYMENT_ENVIRONMENT: ${{ inputs.target_environment }}');
  expect(smoke).toContain('EXPECTED_DEPLOYMENT_SHA: ${{ inputs.expected_sha }}');
  expect(productionTest).toContain('EXPECTED_DEPLOYMENT_ENVIRONMENT y EXPECTED_DEPLOYMENT_SHA son obligatorios.');
  expect(productionTest).toContain('await runDeploymentSmoke({');
  expect(productionTest).toContain('expectedEnvironment: expectedDeploymentEnvironment');
  expect(productionTest).toContain('expectedSha: expectedDeploymentSha');
  const identity = read('scripts/ci/deployment-identity.mjs');
  expect(identity).toContain('reply?.statusCode !== 200');
  expect(identity).toContain("body?.status !== 'healthy'");
  expect(identity).toContain('observedEnvironment !== expectedEnvironment || observedSha !== expectedSha');
  const orderedSmoke = read('scripts/ci/deployment-smoke.mjs');
  expect(orderedSmoke.indexOf('await waitForDeploymentIdentity(')).toBeGreaterThan(-1);
  expect(orderedSmoke.indexOf('await readPublic(path)')).toBeGreaterThan(
    orderedSmoke.indexOf('await waitForDeploymentIdentity('),
  );
});
it('keeps Vercel builds isolated from staging preflight and production database credentials', () => {
  const vercel = JSON.parse(read('vercel.json')) as Record<string, unknown> & { buildCommand: string };
  const localDatabaseUrl = 'postgresql://test:test@127.0.0.1:5114/tcp_test_ci';

  expect(vercel.buildCommand).not.toContain('verify:staging');
  expect(vercel.buildCommand).toBe(
    `DATABASE_URL=${localDatabaseUrl} DIRECT_URL=${localDatabaseUrl} DATABASE_URL_TEST=${localDatabaseUrl} pnpm run build`,
  );
  expect(vercel).not.toHaveProperty('env');
  expect(vercel).not.toHaveProperty('build.env');
  const mobile = read('.github/workflows/mobile.yml');

  expect(vercel.buildCommand).not.toContain('run-prisma-schema-sync.sh');
  expect(vercel.buildCommand).not.toContain('db push');
  expect(vercel.buildCommand).not.toContain('bootstrap-test-db.mjs');
  expect(mobile).toContain("      - 'mobile/**'");
  expect(mobile).not.toContain("      - '.github/workflows/mobile.yml'");
});
it('collects blob coverage per shard and checks thresholds only on merge', () => {
  const ci = read('.github/workflows/ci.yml');
  expect(ci).toContain('--reporter=blob');
  expect(ci).toContain('include-hidden-files: true');
  expect(ci).toContain('.vitest-reports');
  const config = read('vitest.config.mjs');
  expect(config).toContain('CI_COVERAGE_MERGE');
  for (const scope of [
    'src/lib/api/**/*.{ts,tsx}',
    'src/lib/auth/**/*.{ts,tsx}',
    'src/lib/db/**/*.{ts,tsx}',
    'src/lib/server-actions/**/*.{ts,tsx}',
    'src/features/contabilidad/domain/**/*.{ts,tsx}',
  ]) {
    expect(config).toContain(scope);
  }
  for (const metric of ['statements', 'branches', 'functions', 'lines']) {
    expect(config).toContain(`${metric}: 80`);
  }
});
it('accepts only all-success required results', async () => {
  const { checkRequiredResults } = await import('../required-checks.mjs');
  const names = ['lint', 'typecheck', 'test', 'coverage', 'integration', 'build'];
  const good = Object.fromEntries(names.map(name => [name, { result: 'success' }]));
  expect(() => checkRequiredResults(good)).not.toThrow();
  expect(
    () => checkRequiredResults({ ...good, 'post-deploy-smoke': { result: 'success' } }, true),
  ).not.toThrow();
  expect(() => checkRequiredResults(good, true)).toThrow();
  for (const result of ['failure', 'skipped', 'cancelled', '', undefined]) {
    expect(() => checkRequiredResults({ ...good, build: { result } })).toThrow();
    expect(
      () => checkRequiredResults({ ...good, 'post-deploy-smoke': { result } }, true),
    ).toThrow();
  }
  expect(() => checkRequiredResults({})).toThrow();
});
it('declares compatible Vitest package families', () => {
  const deps = JSON.parse(read('package.json')).devDependencies;
  expect(deps.vitest).toBe(deps['@vitest/ui']);
  expect(deps.vitest).toBe(deps['@vitest/coverage-v8']);
  expect(deps.vitest).toBe('^3.2.4');
});

it.each([
  ['.github/workflows/ci.yml', 'test', ['pnpm run test:node', 'pnpm exec vitest run']],
  ['.github/workflows/ci.yml', 'coverage', ['pnpm exec vitest run --merge-reports']],
  ['.github/workflows/integration.yml', 'integration', [
    'pnpm exec prisma migrate deploy',
    'pnpm run test:integration',
  ]],
])('generates Prisma explicitly after install for %s → %s', (path, name, commands) => {
  const job = workflowJob(read(path), name);
  const install = job.indexOf('run: pnpm install --frozen-lockfile');
  const generate = job.indexOf('run: pnpm run prisma:generate');

  expect(install).toBeGreaterThanOrEqual(0);
  expect(generate).toBeGreaterThan(install);
  for (const command of commands) {
    expect(job.indexOf(`run: ${command}`)).toBeGreaterThan(generate);
  }
});

it('reports dependency results after, and independently of, the required gate', () => {
  const job = workflowJob(read('.github/workflows/ci.yml'), 'required-checks');
  const gate = job.indexOf('run: node scripts/ci/required-checks.mjs');
  const report = job.indexOf('      - name: Summarize dependency results');
  expect(gate).toBeGreaterThan(-1);
  expect(report).toBeGreaterThan(gate);
  expect(job.slice(0, report)).not.toContain('continue-on-error');
  const step = job.slice(report);
  expect(step).toContain('if: always()');
  expect(step).toContain('continue-on-error: true');
  expect(step).toContain('REQUIRED_RESULTS: ${{ toJSON(needs) }}');
  expect(step).toContain('run: node scripts/ci/report-required-results.mjs');
});

it('reports only known dependency states without claiming a missing check succeeded', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ci-summary-'));
  const output = join(dir, 'summary.md');
  try {
    execFileSync(process.execPath, ['scripts/ci/report-required-results.mjs'], {
      env: {
        GITHUB_STEP_SUMMARY: output,
        GITHUB_RUN_ID: '12345',
        GITHUB_RUN_ATTEMPT: '2',
        REQUIRED_RESULTS: JSON.stringify({
          lint: { result: 'failure' }, typecheck: { result: 'success' },
          test: { result: 'cancelled' }, coverage: { result: 'skipped' },
          integration: { result: 'unexpected raw value' },
        }),
      },
    });
    const summary = read(output);
    expect(summary).toContain('Run 12345, attempt 2');
    for (const row of ['lint | failure', 'typecheck | success', 'test | cancelled',
      'coverage | skipped', 'integration | unknown', 'build | missing']) {
      expect(summary).toContain(`| ${row} |`);
    }
    expect(summary).not.toContain('unexpected raw value');
    expect(summary).not.toContain('All checks passed');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it('measures only the PostgreSQL phase without weakening its existing steps', () => {
  const workflow = read('.github/workflows/integration.yml');
  const pg = workflowJob(workflow, 'integration');
  const start = pg.indexOf('      - name: Start measured PostgreSQL phase');
  const first = pg.indexOf('      - name: Install dependencies');
  const last = pg.indexOf('      - name: Inventory reconciliation (PostgreSQL)');
  const finish = pg.indexOf('      - name: Summarize measured PostgreSQL phase');
  expect(start).toBeGreaterThan(pg.indexOf('      - name: Set up Node.js'));
  expect(first).toBeGreaterThan(start);
  expect(last).toBeGreaterThan(first);
  expect(finish).toBeGreaterThan(last);
  expect(pg.slice(start, first)).toContain('continue-on-error: true');
  expect(pg.slice(start, first)).toContain('run: node scripts/ci/pg-phase-timing.mjs start');
  expect(pg.slice(first, finish)).not.toContain('continue-on-error');
  expect(pg.slice(finish)).toContain('if: always()');
  expect(pg.slice(finish)).toContain('continue-on-error: true');
  expect(pg.slice(finish)).toContain('CI_PG_PHASE_RESULT: ${{ job.status }}');
  expect(pg.slice(finish)).toContain('run: node scripts/ci/pg-phase-timing.mjs finish');
  expect(workflowJob(workflow, 'e2e')).not.toContain('pg-phase-timing');
});
