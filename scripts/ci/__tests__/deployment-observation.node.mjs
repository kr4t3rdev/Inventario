import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { classifyDeploymentObservation } from '../deployment-observation.mjs';

const expected = Object.freeze({ repository: 'fixture/example', provider: 'fixture-provider', environment: 'Fixture / staging', sha: 'a'.repeat(40) });
const observation = (extra = {}) => Object.freeze({ ...expected, type: 'deployment_status', state: 'success', deploymentId: 'dep-1', statusId: 'status-1', ...extra });
const classify = (event, previous = []) => classifyDeploymentObservation(event, expected, previous);

test('commit statuses cannot be classified as deployment-status observations', () => {
  for (const provider of ['fixture-provider', 'other-provider']) {
    assert.equal(classify(observation({ type: 'status', provider })), 'unsupported-kind');
  }
});

test('expected repository, provider, environment and SHA must match exactly', () => {
  for (const extra of [{ repository: 'other/example' }, { provider: 'other-provider' },
    { environment: 'Fixture / production' }, { sha: 'b'.repeat(40) }]) {
    assert.equal(classify(observation(extra)), 'unexpected-identity');
  }
});

test('incomplete observation and partial SHA are not classifiable', () => {
  for (const extra of [{ statusId: '' }, { deploymentId: null }, { sha: 'abc' }, { state: null }]) {
    assert.equal(classify(observation(extra)), 'invalid-observation');
  }
});

test('non-success is recorded as non-success, never as candidate success', () => {
  for (const state of ['in_progress', 'pending', 'failure', 'inactive']) {
    assert.equal(classify(observation({ state })), 'not-success');
  }
});

test('first success after in-progress is only a new success observation', () => {
  const previous = Object.freeze([observation({ state: 'in_progress', statusId: 'previous' })]);
  assert.equal(classify(observation(), previous), 'new-success-record');
  assert.equal(classify(observation()), 'new-success-record');
});

test('same status ID and identical metadata is a repeated record, not a smoke result', () => {
  const previous = Object.freeze([observation()]);
  assert.equal(classify(observation(), previous), 'repeated-status-record');
  assert.equal(classify(observation(), previous), 'repeated-status-record');
  assert.deepEqual(previous, [observation()]);
});

test('same record ID with divergent metadata is a conflict', () => {
  for (const extra of [{ state: 'failure' }, { deploymentId: 'dep-2' }, { sha: 'b'.repeat(40) },
    { provider: 'other-provider' }, { environment: 'Fixture / production' }]) {
    assert.equal(classify(observation(extra), [observation()]), 'conflicting-status-record');
  }
});

test('same deployment ID and SHA with new successful status has unknown physical identity', () => {
  assert.equal(classify(observation({ statusId: 'status-2' }), [observation()]), 'physical-identity-unknown');
});

test('new deployment ID at same SHA is a new success record, not proof of physical identity', () => {
  assert.equal(classify(observation({ statusId: 'status-2', deploymentId: 'dep-2' }), [observation()]), 'new-success-record');
});

test('different repositories and their status IDs are independent in the evidence list', () => {
  assert.equal(classify(observation(), [observation({ repository: 'other/example' })]), 'new-success-record');
});

test('new status under a conflicting deployment identity does not reuse earlier evidence', () => {
  assert.equal(classify(observation({ statusId: 'status-2' }), [observation({ sha: 'b'.repeat(40) })]), 'conflicting-deployment-record');
});


test('missing expected identity and incomplete history cannot yield a success record', () => {
  assert.throws(() => classifyDeploymentObservation(observation(), { ...expected, sha: '' }), /expected identity/);
  assert.equal(classify(observation(), [observation({ statusId: null })]), 'invalid-history');
});

test('new observations are included in the existing Node test entrypoint', () => {
  const scripts = JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url))).scripts;
  assert.ok(scripts['test:node'].includes('scripts/ci/__tests__/deployment-observation.node.mjs'));
});

test('repeated non-success is never eligible even when the same status was recorded', () => {
  for (const state of ['in_progress', 'pending', 'failure', 'inactive']) {
    const record = observation({ state });
    assert.equal(classify(record, [record]), 'not-success');
  }
});
