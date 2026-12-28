import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { buildDeploymentReviewReport } from '../deployment-review-report.mjs';

const fixture = JSON.parse(readFileSync(new URL('../fixtures/deployment-review-fixtures.json', import.meta.url)));
const report = () => buildDeploymentReviewReport(fixture);
const byName = (result, name) => result.cases.find((item) => item.name === name);

test('synthetic report distinguishes decisions without an operational result', () => {
  const result = report();
  assert.equal(result.mode, 'synthetic-simulation-only');
  assert.equal(result.matchesExpectations, true);
  assert.deepEqual(result.cases.map(({ name, decision }) => [name, decision]), [
    ['first-success', 'verify-before-smoke'], ['confirmed-replay', 'ignore-confirmed-replay'],
    ['unmapped-receipt', 'manual-required'],
    ['failed-replay', 'verify-before-smoke'], ['ambiguous-status', 'manual-required'],
    ['mapped-status', 'verified-for-smoke-review'], ['wrong-sha', 'not-eligible'],
    ['non-terminal', 'not-eligible'],
  ]);
  assert.deepEqual(result.expectedIdentity, fixture.expected);
  assert.equal(result.cases.some((item) => 'smokeResult' in item || 'deploymentVerified' in item), false);
});

test('the report distinguishes supplied synthetic identity evidence from physical evidence', () => {
  const result = report();
  assert.equal(byName(result, 'first-success').identityEvidence, 'not-provided');
  assert.equal(byName(result, 'ambiguous-status').identityEvidence, 'synthetic-provided');
  assert.equal(byName(result, 'ambiguous-status').physicalEvidence, 'not-provided');
  assert.equal(byName(result, 'mapped-status').physicalEvidence, 'synthetic-provided');
  assert.equal(byName(result, 'wrong-sha').observedIdentity.sha, 'b'.repeat(40));
});

test('unexpected fixture decisions remain explicit mismatch, not green', () => {
  const wrong = structuredClone(fixture);
  wrong.cases[0].expectedDecision = 'ignore-confirmed-replay';
  const result = buildDeploymentReviewReport(wrong);
  assert.equal(result.matchesExpectations, false);
  assert.equal(result.cases[0].matchesExpectation, false);
  assert.equal(result.cases[0].decision, 'verify-before-smoke');
});

test('non-synthetic fixture or missing record reference is refused', () => {
  assert.throws(() => buildDeploymentReviewReport({ ...fixture, mode: 'live' }), /synthetic/i);
  const wrong = structuredClone(fixture);
  wrong.cases[0].observation = 'missing';
  assert.throws(() => buildDeploymentReviewReport(wrong), /record/i);
});

test('local report entrypoint reads only its fixed synthetic fixture', () => {
  const output = execFileSync(process.execPath, ['scripts/ci/deployment-review-report.mjs'], { encoding: 'utf8' });
  assert.deepEqual(JSON.parse(output), report());
});

test('candidate is manual-only and contains only the two offline Node commands', () => {
  const candidate = readFileSync(new URL('../../../openspec/changes/fortalecer-ci-cd/fixtures/deployment-review-candidate.yml', import.meta.url), 'utf8');
  assert.match(candidate, /^on:\n  workflow_dispatch:\n\njobs:/m);
  assert.deepEqual([...candidate.matchAll(/^\s*- run: (.+)$/gm)].map((match) => match[1]), [
    'node --test scripts/ci/__tests__/deployment-review-report.node.mjs',
    'node scripts/ci/deployment-review-report.mjs',
  ]);
  assert.doesNotMatch(candidate, /^\s*(uses|environment|permissions|secrets|deployment_status|status|push|pull_request|schedule|workflow_call):/m);
  assert.match(candidate, /simulation only/i);
});

test('report tests register in the existing local Node entrypoint', () => {
  const { scripts } = JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url)));
  assert.ok(scripts['test:node'].includes('scripts/ci/__tests__/deployment-review-report.node.mjs'));
});

test('reports conservative diagnostic codes without leaking physical IDs or claiming authority', () => {
  const result = report();
  assert.equal(byName(result, 'first-success').diagnostic, 'verification-not-established');
  assert.equal(byName(result, 'confirmed-replay').diagnostic, 'synthetic-exact-receipt-replay');
  assert.equal(byName(result, 'unmapped-receipt').diagnostic, 'evidence-insufficient-or-conflicting');
  assert.equal(byName(result, 'ambiguous-status').diagnostic, 'evidence-insufficient-or-conflicting');
  assert.equal(byName(result, 'mapped-status').diagnostic, 'synthetic-correlation-for-review-only');
  assert.equal(byName(result, 'wrong-sha').diagnostic, 'unexpected-identity');
  assert.equal(byName(result, 'non-terminal').diagnostic, 'not-success');
  assert.equal(JSON.stringify(result).includes('physical-1'), false);
});
