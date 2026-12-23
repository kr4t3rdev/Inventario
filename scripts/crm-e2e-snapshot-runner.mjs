import snapshot from './crm-e2e-snapshot.ts';

const [scenario, serialized] = process.argv.slice(2);
if (!['valid', 'retry', 'refund', 'cashback'].includes(scenario) || !serialized) {
  throw new Error('Invalid CRM E2E snapshot scenario.');
}
const fixture = JSON.parse(serialized);
if (!['tenantId', 'clienteId', 'cuponId', 'programaId'].every(key => typeof fixture[key] === 'string' && fixture[key])) {
  throw new Error('Invalid CRM E2E snapshot fixture.');
}
process.stdout.write(JSON.stringify(await snapshot.snapshotCrmScenario(scenario, fixture)));
