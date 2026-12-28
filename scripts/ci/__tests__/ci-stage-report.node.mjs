import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { summarizeCiStages } from '../ci-stage-report.mjs';

const expected = { id: 10, attempt: 1, sha: 'a'.repeat(40), branch: 'main', event: 'push', workflowId: 20 };
const at = (s) => new Date(Date.UTC(2026, 11, 25) + s * 1000).toISOString();
const names = ['Lint', 'Typecheck', ...[1, 2, 3, 4].map((i) => `Test (shard ${i}/4)`),
  'integration / Integration tests (PostgreSQL)', 'Combined unit coverage', 'Build', 'Required CI checks',
  'integration / Chromium E2E (manual, PostgreSQL aislado)'];
const fixture = () => ({
  expected,
  run: { id: 10, run_attempt: 1, head_sha: expected.sha, head_branch: 'main', event: 'push',
    workflow_id: 20, status: 'completed', conclusion: 'success', run_started_at: at(0) },
  jobs: { total_count: names.length, jobs: names.map((name, i) => ({
    id: i + 1, run_id: 10, run_attempt: 1, head_sha: expected.sha, name, status: 'completed',
    conclusion: i === 10 ? 'skipped' : 'success', started_at: at([1, 1, 1, 1, 1, 1, 2, 25, 60, 70, 0][i]),
    completed_at: at([14, 10, 15, 20, 24, 18, 55, 35, 66, 73, 0][i]),
  })) },
});

test('reports observed final predecessor and longest eligible stage, not sum of parallel jobs', () => {
  const report = summarizeCiStages(fixture());
  assert.deepEqual(report.identity, expected);
  assert.equal(report.wallSeconds, 73);
  assert.equal(report.stages.length, 11);
  assert.deepEqual(report.longestStages, [names[6]]);
  assert.deepEqual(report.buildObservation, { lastCompleted: [names[6]], gapSeconds: 5 });
  assert.equal(report.stages.at(-1).seconds, null);
  assert.match(report.scope, /not billed time or optimal critical path/);
});

test('preserves ties and zero gap, independent of source ordering', () => {
  const f = fixture();
  f.jobs.jobs[7].completed_at = at(55);
  f.jobs.jobs[8].started_at = at(55);
  f.jobs.jobs.reverse();
  const report = summarizeCiStages(f);
  assert.deepEqual(report.buildObservation, { lastCompleted: [names[6], names[7]], gapSeconds: 0 });
  assert.deepEqual(report.longestStages, [names[6]]);
});

test('does not fabricate observation for failed, skipped, incomplete or contradictory prerequisite', () => {
  for (const patch of [{ conclusion: 'failure' }, { conclusion: 'skipped' },
    { conclusion: 'cancelled', completed_at: null }, { status: 'in_progress', conclusion: null, completed_at: null },
    { completed_at: at(61) }]) {
    const f = fixture();
    Object.assign(f.jobs.jobs[6], patch);
    assert.equal(summarizeCiStages(f).buildObservation, null);
  }
  const f = fixture();
  f.jobs.jobs[8].conclusion = 'skipped';
  assert.equal(summarizeCiStages(f).buildObservation, null);
  f.jobs.jobs[8].conclusion = 'success';
  f.run.status = 'in_progress'; f.run.conclusion = null;
  assert.equal(summarizeCiStages(f).buildObservation, null);
});

test('rejects unknown, duplicate or absent stage labels and mixed metadata identity', () => {
  for (const patch of [{ name: names[0] }, { name: 'Other' }, { run_attempt: 2 }, { completed_at: at(0) }]) {
    const f = fixture();
    Object.assign(f.jobs.jobs[1], patch);
    assert.throws(() => summarizeCiStages(f));
  }
  const f = fixture();
  f.jobs.jobs.pop(); f.jobs.total_count--;
  assert.throws(() => summarizeCiStages(f));
});

test('manual stdin CLI reproduces report without fetching, triggering or approving anything', () => {
  const f = fixture();
  const output = execFileSync(process.execPath, ['scripts/ci/ci-stage-report.mjs'], { input: JSON.stringify(f) });
  assert.deepEqual(JSON.parse(output), summarizeCiStages(f));
});

test('longest is unavailable for incomplete measurements and retains actual ties', () => {
  const f = fixture();
  f.jobs.jobs[0].completed_at = at(54);
  assert.deepEqual(summarizeCiStages(f).longestStages, [names[0], names[6]]);
  f.jobs.jobs[0].completed_at = null;
  const report = summarizeCiStages(f);
  assert.equal(report.longestStages, null);
  assert.equal(report.stages[0].seconds, null);
});
