import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { decideSmokeObservation } from './deployment-observation-policy.mjs';

const identity = ({ repository, provider, environment, sha }) => ({ repository, provider, environment, sha });
const diagnostic = ({ classification, decision }) => ({
  'verify-before-smoke': 'verification-not-established',
  'ignore-confirmed-replay': 'synthetic-exact-receipt-replay',
  'manual-required': 'evidence-insufficient-or-conflicting',
  'verified-for-smoke-review': 'synthetic-correlation-for-review-only',
  'not-eligible': classification,
})[decision];

// Local synthetic-only presentation. Receipt and verification values are fixtures,
// not evidence of a real deployment or instructions to perform a check.
export function buildDeploymentReviewReport(fixture) {
  if (fixture?.mode !== 'synthetic' || !Array.isArray(fixture.cases) || !fixture.cases.length) {
    throw new TypeError('Nonempty synthetic fixture required');
  }
  const record = (id) => {
    if (typeof id !== 'string' || !Object.hasOwn(fixture.records ?? {}, id)) throw new Error('Unknown fixture record');
    return { ...fixture.expected, ...fixture.records[id] };
  };
  const verification = (value) => value ? {
    observation: record(value.observation), identity: { ...fixture.expected, ...value.identity },
    state: value.state, physical: value.physical,
  } : null;
  const cases = fixture.cases.map((scenario) => {
    const observation = record(scenario.observation);
    const check = verification(scenario.verification);
    const result = decideSmokeObservation({
      observation, expected: fixture.expected, previous: (scenario.previous ?? []).map(record),
      receipts: (scenario.receipts ?? []).map((receipt) => ({
        observation: record(receipt.observation), outcome: receipt.outcome, verification: verification(receipt.verification),
      })), verification: check,
    });
    return {
      name: scenario.name, ...result, diagnostic: diagnostic(result), observedIdentity: identity(observation),
      identityEvidence: check ? 'synthetic-provided' : 'not-provided',
      physicalEvidence: check?.physical ? 'synthetic-provided' : 'not-provided',
      expectedDecision: scenario.expectedDecision, matchesExpectation: result.decision === scenario.expectedDecision,
    };
  });
  return { mode: 'synthetic-simulation-only', expectedIdentity: identity(fixture.expected), cases,
    matchesExpectations: cases.every((item) => item.matchesExpectation) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const fixture = JSON.parse(readFileSync(new URL('./fixtures/deployment-review-fixtures.json', import.meta.url)));
  const report = buildDeploymentReviewReport(fixture);
  console.log(JSON.stringify(report, null, 2));
  if (!report.matchesExpectations) process.exitCode = 1;
}
