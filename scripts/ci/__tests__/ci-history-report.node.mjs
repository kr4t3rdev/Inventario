import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { summarizeCiHistory } from '../ci-history-report.mjs';

const at = (s) => new Date(Date.UTC(2026, 11, 26) + s * 1000).toISOString();
const names = ['Lint', 'Typecheck', ...[1, 2, 3, 4].map((i) => `Test (shard ${i}/4)`),
  'integration / Integration tests (PostgreSQL)', 'Combined unit coverage', 'Build', 'Required CI checks',
  'integration / Chromium E2E (manual, PostgreSQL aislado)'];
const sample = (id, pg, event = 'push', fingerprint = 'f'.repeat(64), attempt = 1) => {
  const expected = { id, attempt, sha: 'a'.repeat(40), branch: event === 'push' ? 'main' : 'qa', event, workflowId: 20 };
  const build = Math.max(pg + 2, 35) + 5;
  return {
    expected, workflowFingerprint: fingerprint,
    run: { id, run_attempt: attempt, head_sha: expected.sha, head_branch: expected.branch,
      event, workflow_id: 20, status: 'completed', conclusion: 'success', run_started_at: at(0) },
    jobs: { total_count: names.length, jobs: names.map((name, i) => ({
      id: id * 100 + i + 1, run_id: id, run_attempt: attempt, head_sha: expected.sha, name,
      status: 'completed', conclusion: i === 10 ? 'skipped' : 'success',
      started_at: at([1, 1, 1, 1, 1, 1, 2, 25, build, build + 10, 0][i]),
      completed_at: at([14, 10, 15, 20, 24, 18, pg + 2, 35, build + 6, build + 13, 0][i]),
    })) },
  };
};

test('reports median and range only from three comparable first attempts, preserving identity and scope', () => {
  const report = summarizeCiHistory([sample(1, 41), sample(2, 51), sample(3, 61)]);
  assert.equal(report.groups.length, 1);
  const group = report.groups[0];
  assert.deepEqual(group.metrics.postgresSeconds, { median: 51, min: 41, max: 61 });
  assert.deepEqual(group.metrics.buildGapSeconds, { median: 5, min: 5, max: 5 });
  assert.deepEqual(group.included.map(({ id, attempt }) => [id, attempt]), [[1, 1], [2, 1], [3, 1]]);
  assert.match(report.scope, /not causal|not billing/);
  assert.match(report.scope, /supplied workflow fingerprint/);
});

test('does not mix trigger types, workflow IDs or supplied workflow fingerprints, and reports small sample N/D', () => {
  const other = sample(4, 50); other.expected.workflowId = 21; other.run.workflow_id = 21;
  const report = summarizeCiHistory([sample(1, 50), sample(2, 50, 'pull_request'), sample(3, 50, 'push', 'b'.repeat(64)), other]);
  assert.equal(report.groups.length, 4);
  assert.ok(report.groups.every((g) => g.included.length === 1 && g.metrics === null));
});

test('retains failed, skipped-required, incomplete, retry and unexpected manual-E2E measurements as exclusions', () => {
  const f = sample(4, 50); f.run.conclusion = 'failure'; f.jobs.jobs[6].conclusion = 'failure';
  const s = sample(5, 50); s.jobs.jobs[1].conclusion = 'skipped';
  const p = sample(6, 50); p.jobs.jobs[0].status = 'in_progress'; p.jobs.jobs[0].conclusion = null; p.jobs.jobs[0].completed_at = null;
  const m = sample(7, 50); m.jobs.jobs[10].conclusion = 'success';
  const group = summarizeCiHistory([sample(1, 40), sample(2, 50), sample(1, 99, 'push', 'f'.repeat(64), 2), f, s, p, m]).groups[0];
  assert.equal(group.included.length, 2);
  assert.equal(group.metrics, null);
  assert.deepEqual(group.excluded.map(({ reason }) => reason), ['retry', 'not-complete-success', 'not-complete-success', 'not-complete-success', 'not-complete-success']);
});

test('rejects duplicate attempt, invalid fingerprint, mismatched SHA and invalid timing', () => {
  assert.throws(() => summarizeCiHistory([sample(1, 50), sample(1, 60)]), /duplicate/i);
  assert.throws(() => summarizeCiHistory([sample(1, 50, 'push', 'bad')]), /fingerprint/i);
  const f = sample(1, 50); f.jobs.jobs[0].head_sha = 'b'.repeat(40);
  assert.throws(() => summarizeCiHistory([f]), /identidad/i);
  const m = sample(1, 50); m.jobs.jobs[0].completed_at = at(0);
  assert.throws(() => summarizeCiHistory([m]), /tiempo/i);
});

test('manual stdin CLI returns the same offline report; no external authority', () => {
  const input = [sample(1, 40), sample(2, 50), sample(3, 60), sample(4, 70)];
  const output = execFileSync(process.execPath, ['scripts/ci/ci-history-report.mjs'], { input: JSON.stringify(input) });
  const report = JSON.parse(output);
  assert.deepEqual(report, summarizeCiHistory(input));
  assert.deepEqual(report.groups[0].metrics.postgresSeconds, { median: 55, min: 40, max: 70 });
});

test('excludes internally contradictory stage chronology rather than reporting a duration comparison', () => {
  const f = sample(1, 50);
  f.jobs.jobs[9].started_at = at(2);
  f.jobs.jobs[9].completed_at = at(5);
  const group = summarizeCiHistory([f]).groups[0];
  assert.equal(group.included.length, 0);
  assert.equal(group.excluded[0].reason, 'not-complete-success');
});
