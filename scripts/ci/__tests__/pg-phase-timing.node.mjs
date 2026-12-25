import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { renderPgPhaseTiming } from '../pg-phase-timing.mjs';

test('reports measured wall-clock interval and observed status without billing or approval claims', () => {
  for (const status of ['success', 'failure', 'cancelled']) {
    const report = renderPgPhaseTiming('1000', 2234, status);
    assert.match(report, /Elapsed measured interval: 1234 ms/);
    assert.match(report, new RegExp(`Job status at observation: ${status}`));
    assert.match(report, /not billed time/i);
    assert.match(report, /last reached PostgreSQL phase step/i);
    assert.doesNotMatch(report, /All checks passed|entire job/);
  }
});

test('missing, malformed or regressing wall-clock data is unavailable, never fabricated zero', () => {
  for (const [start, end] of [
    [undefined, 2000], ['0', 2000], ['-1', 2000], ['1e3', 2000],
    ['9007199254740992', 2000], ['1000', 999], ['1000', Number.NaN],
  ]) {
    assert.match(renderPgPhaseTiming(start, end, 'failure'), /Elapsed measured interval: unavailable/);
  }
  assert.match(renderPgPhaseTiming('1000', 1000, 'success'), /Elapsed measured interval: 0 ms/);
  const unknown = renderPgPhaseTiming('1000', 2000, 'untrusted raw status');
  assert.match(unknown, /Job status at observation: unknown/);
  assert.doesNotMatch(unknown, /untrusted raw status/);
});

test('CLI records start and appends a report only to runner-provided files', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ci-pg-phase-'));
  const envFile = join(dir, 'env');
  const summaryFile = join(dir, 'summary.md');
  const run = (mode, env) => execFileSync(process.execPath, ['scripts/ci/pg-phase-timing.mjs', mode], { env });
  try {
    const before = Date.now();
    run('start', { GITHUB_ENV: envFile });
    const match = /^CI_PG_PHASE_START_MS=(\d+)\n$/.exec(readFileSync(envFile, 'utf8'));
    assert.ok(match);
    assert.ok(Number(match[1]) >= before && Number(match[1]) <= Date.now());
    run('finish', { GITHUB_STEP_SUMMARY: summaryFile, CI_PG_PHASE_START_MS: match[1], CI_PG_PHASE_RESULT: 'failure' });
    let report = readFileSync(summaryFile, 'utf8');
    assert.match(report, /Elapsed measured interval: \d+ ms/);
    assert.match(report, /Job status at observation: failure/);
    run('finish', { GITHUB_STEP_SUMMARY: summaryFile, CI_PG_PHASE_RESULT: 'cancelled' });
    report = readFileSync(summaryFile, 'utf8');
    assert.match(report, /Elapsed measured interval: unavailable/);
    assert.match(report, /Job status at observation: cancelled/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
