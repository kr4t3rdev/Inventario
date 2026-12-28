import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { decideSmokeObservation } from '../deployment-observation-policy.mjs';

const expected = Object.freeze({ repository: 'fixture/example', provider: 'fixture-provider', environment: 'Fixture / staging', sha: 'a'.repeat(40) });
const event = (extra = {}) => Object.freeze({ ...expected, type: 'deployment_status', state: 'success', deploymentId: 'dep-1', statusId: 'status-1', ...extra });
const verified = (observation = event(), extra = {}) => Object.freeze({ observation, identity: expected, state: 'verified', ...extra });
const receipt = (observation = event(), extra = {}) => Object.freeze({ observation, verification: verified(observation, { physical: physical(observation) }), outcome: 'smoke-confirmed', ...extra });
const decide = (observation = event(), details = {}) => decideSmokeObservation({ observation, expected, ...details });
const physical = (observation = event()) => ({ statusId: observation.statusId, mappedDeploymentId: 'physical-1', observedDeploymentId: 'physical-1' });

test('only an exact repeated status with a confirmed receipt is ignored', () => {
  const details = Object.freeze({ previous: Object.freeze([event()]), receipts: Object.freeze([receipt()]) });
  assert.deepEqual(decide(event(), details), { classification: 'repeated-status-record', decision: 'ignore-confirmed-replay' });
  assert.deepEqual(details.receipts, [receipt()]);
});

test('mere repeated record, pending and failed receipt must be verified', () => {
  for (const receipts of [[], [receipt(event(), { outcome: 'pending' })], [receipt(event(), { outcome: 'failed' })]]) {
    assert.equal(decide(event(), { previous: [event()], receipts }).decision, 'verify-before-smoke');
  }
});

test('receipt with unconfirmed or different verification cannot authorize ignoring', () => {
  for (const verification of [null, verified(event(), { state: 'unconfirmed' }), verified(event(), { identity: { ...expected, sha: 'b'.repeat(40) } })]) {
    assert.equal(decide(event(), { previous: [event()], receipts: [receipt(event(), { verification })] }).decision, 'verify-before-smoke');
  }
});

test('another status receipt does not authorize skipping a new successful record', () => {
  const observation = event({ deploymentId: 'dep-2', statusId: 'status-2' });
  assert.equal(decide(observation, { previous: [event()], receipts: [receipt()] }).decision, 'verify-before-smoke');
});

test('same deployment and SHA, distinct status requires verification, not reuse of receipt', () => {
  const observation = event({ statusId: 'status-2' });
  assert.deepEqual(decide(observation, { previous: [event()], receipts: [receipt()] }),
    { classification: 'physical-identity-unknown', decision: 'verify-before-smoke' });
  assert.equal(decide(observation, { previous: [event()], verification: verified(observation) }).decision, 'manual-required');
});

test('a new logical deployment at same SHA also cannot prove physical identity alone', () => {
  const observation = event({ deploymentId: 'dep-2', statusId: 'status-2' });
  assert.equal(decide(observation, { previous: [event()], verification: verified(observation) }).decision, 'manual-required');
});

test('physical mapping tied to this distinct status and matching observed physical ID enables review only', () => {
  const observation = event({ statusId: 'status-2' });
  assert.equal(decide(observation, { previous: [event()], verification: verified(observation, { physical: physical(observation) }) }).decision, 'verified-for-smoke-review');
});

test('missing, mismatched or unrelated physical evidence requires manual review', () => {
  const observation = event({ statusId: 'status-2' });
  for (const evidence of [null, { ...physical(observation), observedDeploymentId: 'physical-2' }, { ...physical(observation), statusId: 'status-1' }]) {
    assert.equal(decide(observation, { previous: [event()], verification: verified(observation, { physical: evidence }) }).decision, 'manual-required');
  }
});

test('first successful observation requires identity verification; success enables review, never execution', () => {
  assert.equal(decide().decision, 'verify-before-smoke');
  assert.equal(decide(event(), { verification: verified() }).decision, 'manual-required');
  assert.equal(decide(event(), { verification: verified(event(), { physical: physical() }) }).decision, 'verified-for-smoke-review');
  assert.equal(decide(event(), { verification: verified(event(), { state: 'unconfirmed' }) }).decision, 'manual-required');
  assert.equal(decide(event(), { verification: verified(event({ statusId: 'other' })) }).decision, 'manual-required');
});

test('repeated unconfirmed observation requires physical identity before another review', () => {
  assert.equal(decide(event(), { previous: [event()], verification: verified() }).decision, 'manual-required');
  assert.equal(decide(event(), { previous: [event()], verification: verified(event(), { physical: physical() }) }).decision, 'verified-for-smoke-review');
});

test('conflicting evidence is not used to skip or confirm', () => {
  assert.equal(decide(event(), { previous: [event()], receipts: [receipt(), receipt(event(), { outcome: 'failed' })] }).decision, 'manual-required');
  assert.equal(decide(event(), { previous: [event()], receipts: [receipt(event({ sha: 'b'.repeat(40) }))] }).decision, 'manual-required');
});

test('non-success, unsupported kind, mismatch and conflicting status cannot enable smoke', () => {
  for (const observation of [event({ state: 'failure' }), event({ type: 'status' }), event({ sha: 'b'.repeat(40) })]) {
    assert.equal(decide(observation, { verification: verified(observation) }).decision, 'not-eligible');
  }
  assert.equal(decide(event({ state: 'failure' }), { previous: [event()] }).decision, 'not-eligible');
});


test('receipt without the corresponding previous observation is not sufficient history', () => {
  assert.equal(decide(event(), { receipts: [receipt()] }).decision, 'manual-required');
  const observation = event({ statusId: 'status-2', deploymentId: 'dep-2' });
  assert.equal(decide(observation, { receipts: [receipt()], verification: verified(observation) }).decision, 'manual-required');
});

test('policy tests are registered in the existing Node test command', () => {
  const { scripts } = JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url)));
  assert.ok(scripts['test:node'].includes('scripts/ci/__tests__/deployment-observation-policy.node.mjs'));
});

test('contradictory or malformed physical receipt evidence cannot suppress a repeated status', () => {
  const confirmed = (proof) => receipt(event(), { verification: verified(event(), { physical: proof }) });
  const other = { ...physical(), mappedDeploymentId: 'physical-2', observedDeploymentId: 'physical-2' };
  assert.equal(decide(event(), { previous: [event()], receipts: [confirmed(physical()), confirmed(other)] }).decision, 'manual-required');
  assert.equal(decide(event(), { previous: [event()], receipts: [confirmed({ ...physical(), observedDeploymentId: 'physical-2' })] }).decision, 'manual-required');
});

test('repeated non-success cannot suppress or enable review even with a claimed receipt', () => {
  const observation = event({ state: 'failure' });
  assert.equal(decide(observation, { previous: [observation], receipts: [receipt(observation)] }).decision, 'not-eligible');
});

test('a claimed confirmed receipt without physical correlation cannot suppress a replay', () => {
  const noPhysical = receipt(event(), { verification: verified() });
  assert.equal(decide(event(), { previous: [event()], receipts: [noPhysical] }).decision, 'manual-required');
});
