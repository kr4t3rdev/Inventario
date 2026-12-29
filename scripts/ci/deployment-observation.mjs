// Classifies normalized observations, not raw webhook payloads. The caller must
// establish their provenance; the result never authorizes, persists or skips a smoke.
const identityFields = ['repository', 'provider', 'environment', 'sha'];
const recordFields = [...identityFields, 'type', 'state', 'deploymentId', 'statusId'];
const text = (value) => typeof value === 'string' && value.trim().length > 0;
const fullSha = (value) => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value);
const validIdentity = (value) => Boolean(value && identityFields.every((field) => text(value[field])) && fullSha(value.sha));
const same = (a, b, fields) => fields.every((field) => a[field] === b[field]);
const validRecord = (value) => validIdentity(value) && value.type === 'deployment_status' &&
  ['state', 'deploymentId', 'statusId'].every((field) => text(value[field]));

export function classifyDeploymentObservation(observation, expected, previous = []) {
  if (!validIdentity(expected)) throw new TypeError('Explicit expected identity required');
  if (!observation) return 'invalid-observation';
  if (observation.type !== 'deployment_status') return 'unsupported-kind';
  if (!validRecord(observation)) return 'invalid-observation';
  if (!Array.isArray(previous) || !previous.every(validRecord)) return 'invalid-history';

  const repoRecords = previous.filter((record) => record.repository === observation.repository);
  const statusRecords = repoRecords.filter((record) => record.statusId === observation.statusId);
  if (statusRecords.some((record) => !same(record, observation, recordFields))) {
    return 'conflicting-status-record';
  }
  if (!same(observation, expected, identityFields)) return 'unexpected-identity';
  if (statusRecords.length) return observation.state === 'success' ? 'repeated-status-record' : 'not-success';

  const deploymentRecords = repoRecords.filter((record) => record.deploymentId === observation.deploymentId);
  if (deploymentRecords.some((record) => !same(record, observation, identityFields))) {
    return 'conflicting-deployment-record';
  }
  if (observation.state !== 'success') return 'not-success';
  // The GitHub deployment ID may correspond to multiple physical deployments.
  // Distinct successful status IDs cannot be collapsed to one physical execution.
  return deploymentRecords.some((record) => record.state === 'success')
    ? 'physical-identity-unknown'
    : 'new-success-record';
}
