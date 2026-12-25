import assert from 'node:assert/strict';
import { test } from 'node:test';
import { summarizeGithubCiAttempt } from '../ci-timing-adapter.mjs';

const at = (s) => new Date(Date.UTC(2026, 11, 25) + s * 1000).toISOString();
const expected = {
  id: 10, attempt: 2, sha: 'a'.repeat(40), branch: 'main', event: 'push', workflowId: 20,
};
const fixture = () => ({
  run: {
    id: 10, run_attempt: 2, head_sha: expected.sha, head_branch: 'main', event: 'push',
    workflow_id: 20, status: 'completed', conclusion: 'success',
    run_started_at: at(0), updated_at: at(99),
  },
  jobs: {
    total_count: 5,
    jobs: [1, 2, 3, 4, 5].map((id) => ({
      id, run_id: 10, run_attempt: 2, head_sha: expected.sha,
      name: id < 5 ? `Test (shard ${id}/4)` : 'Manual',
      status: 'completed', conclusion: id < 5 ? 'success' : 'skipped',
      started_at: at(10), completed_at: id < 5 ? at(10 + id * 10) : at(9),
    })),
  },
});
const summary = ({ run, jobs }) => summarizeGithubCiAttempt(run, jobs, expected);

test('normalizes skipped timing before validation and measures elapsed, not billing or updated_at', () => {
  const report = summary(fixture());
  assert.deepEqual(report.identity, expected);
  assert.equal(report.status, 'completed');
  assert.equal(report.conclusion, 'success');
  assert.equal(report.wallSeconds, 50);
  assert.equal(report.jobSeconds, 100);
  assert.equal(report.jobMinutes, 100 / 60);
  assert.deepEqual(report.skippedJobs, [5]);
  assert.deepEqual(report.shards.seconds, [10, 20, 30, 40]);
  assert.equal(report.shards.spreadSeconds, 30);
  assert.deepEqual(report.results, { success: 4, skipped: 1, failure: 0, cancelled: 0, other: 0, incomplete: 0 });
});

test('rejects mixed run identity, attempt, SHA, branch, event, workflow and partial pages', () => {
  for (const fields of [
    { id: 11 }, { run_attempt: 1 }, { head_sha: 'b'.repeat(40) },
    { head_branch: 'other' }, { event: 'pull_request' }, { workflow_id: 21 },
  ]) {
    const f = fixture();
    Object.assign(f.run, fields);
    assert.throws(() => summary(f), /identidad/i);
  }
  for (const fields of [{ run_id: 11 }, { run_attempt: 1 }, { head_sha: 'b'.repeat(40) }]) {
    const f = fixture();
    Object.assign(f.jobs.jobs[0], fields);
    assert.throws(() => summary(f), /identidad/i);
  }
  const f = fixture();
  f.jobs.total_count += 1;
  assert.throws(() => summary(f), /incompleta/i);
});

test('pending and cancelled without timing remain unknown, not zero or complete', () => {
  for (const cancelled of [false, true]) {
    const f = fixture();
    Object.assign(f.run, { status: cancelled ? 'completed' : 'in_progress', conclusion: cancelled ? 'cancelled' : null });
    Object.assign(f.jobs.jobs[0], {
      status: cancelled ? 'completed' : 'queued', conclusion: cancelled ? 'cancelled' : null,
      started_at: null, completed_at: null,
    });
    const report = summary(f);
    assert.equal(report.wallSeconds, null);
    assert.equal(report.jobSeconds, null);
    assert.equal(report.shards.complete, false);
    assert.deepEqual(report.incompleteJobs, [1]);
    assert.equal(report.results.cancelled, cancelled ? 1 : 0);
    assert.equal(report.results.incomplete, cancelled ? 0 : 1);
  }
});

test('completed failure preserves measured jobs and rejects malformed statuses or timestamps', () => {
  const f = fixture();
  f.run.conclusion = 'failure';
  f.jobs.jobs[0].conclusion = 'failure';
  assert.equal(summary(f).results.failure, 1);
  assert.equal(summary(f).conclusion, 'failure');
  assert.equal(summary(f).wallSeconds, 50);
  f.jobs.jobs[0].completed_at = at(8);
  assert.throws(() => summary(f), /tiempo/i);
  f.jobs.jobs[0].completed_at = at(20);
  f.jobs.jobs[0].conclusion = 'invented';
  assert.throws(() => summary(f), /estado/i);
});
