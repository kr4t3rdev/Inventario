import { classifyDeploymentObservation } from './deployment-observation.mjs';

const identityFields = ['repository', 'provider', 'environment', 'sha'];
const recordFields = [...identityFields, 'type', 'state', 'deploymentId', 'statusId'];
const same = (a, b, fields) => Boolean(a && b && fields.every((field) => a[field] === b[field]));
const verified = (check, observation, expected) => check?.state === 'verified' &&
  same(check.observation, observation, recordFields) && same(check.identity, expected, identityFields);
const physicalMatches = (proof, observation) => proof?.statusId === observation.statusId &&
  typeof proof.mappedDeploymentId === 'string' && proof.mappedDeploymentId.trim().length > 0 &&
  proof.mappedDeploymentId === proof.observedDeploymentId;

/**
 * Pure policy for normalized, provenance-checked observations and trusted receipts.
 * A future adapter must substantiate verification and physical mapping; raw event
 * fields alone are insufficient. Decisions never execute, persist or report smoke success.
 */
export function decideSmokeObservation({ observation, expected, previous = [], receipts = [], verification = null }) {
  const classification = classifyDeploymentObservation(observation, expected, previous);
  const result = (decision) => ({ classification, decision });
  if (!['new-success-record', 'repeated-status-record', 'physical-identity-unknown'].includes(classification)) {
    return result('not-eligible');
  }
  if (!Array.isArray(receipts)) return result('manual-required');
  const relevant = receipts.filter((receipt) => receipt?.observation?.repository === observation.repository &&
    receipt?.observation?.statusId === observation.statusId);
  if (relevant.some((receipt) => !same(receipt.observation, observation, recordFields))) {
    return result('manual-required');
  }
  const identityReceipts = receipts.filter((receipt) => same(receipt?.observation, observation, identityFields));
  if (identityReceipts.some((receipt) => !previous.some((record) => same(record, receipt.observation, recordFields)))) {
    return result('manual-required');
  }
  const confirmed = relevant.filter((receipt) => receipt.outcome === 'smoke-confirmed' &&
    verified(receipt.verification, observation, expected));
  // A claimed receipt without matching physical proof, or divergent proof among
  // receipts for the exact same observation, cannot suppress another review.
  if (confirmed.some((receipt) => !physicalMatches(receipt.verification.physical, observation)) ||
    new Set(confirmed.map((receipt) => receipt.verification.physical?.mappedDeploymentId)).size > 1 ||
    (confirmed.length && confirmed.length !== relevant.length)) return result('manual-required');
  if (classification === 'repeated-status-record' && confirmed.length) return result('ignore-confirmed-replay');
  if (!verification) return result('verify-before-smoke');
  if (!verified(verification, observation, expected)) return result('manual-required');

  // Even the first record requires correlation supplied by a trusted adapter;
  // the helper itself never establishes that provenance or starts a smoke.
  if (!physicalMatches(verification.physical, observation)) return result('manual-required');
  return result('verified-for-smoke-review');
}
