import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runDeploymentSmoke } from '../deployment-smoke.mjs';

const expectedSha = 'a'.repeat(40);
const expectedEnvironment = 'staging';
const position = {
  statusCode: 200,
  body: { status: 'healthy', deploymentEnvironment: expectedEnvironment, deploymentSha: expectedSha },
};
const previous = { ...position, body: { ...position.body, deploymentSha: 'b'.repeat(40) } };
const fixture = (readHealth, readPublic) => ({
  expectedEnvironment, expectedSha, readHealth, readPublic,
  maxAttempts: 2, intervalMs: 0, attemptTimeoutMs: 1000, wait: async () => {},
});

test('verifica identidad convergente antes de consultar ambas páginas públicas', async () => {
  const steps = [];
  const health = [previous, position];
  await runDeploymentSmoke(fixture(async () => {
    steps.push('health');
    return health.shift();
  }, async (path) => { steps.push(path); }));
  assert.deepEqual(steps, ['health', 'health', '/', '/login']);
});

test('un SHA anterior persistente falla y no consulta páginas', async () => {
  const steps = [];
  await assert.rejects(runDeploymentSmoke(fixture(async () => {
    steps.push('health');
    return previous;
  }, async (path) => { steps.push(path); })), /identity not confirmed/i);
  assert.deepEqual(steps, ['health', 'health']);
});

test('no transforma un fallo de comprobación pública en éxito', async () => {
  const steps = [];
  await assert.rejects(runDeploymentSmoke(fixture(async () => {
    steps.push('health');
    return position;
  }, async (path) => {
    steps.push(path);
    throw new Error('fallo controlado');
  })), /fallo controlado/);
  assert.deepEqual(steps, ['health', '/']);
});

test('el smoke manual usa una única secuencia y conserva las comprobaciones públicas', async () => {
  const smoke = await readFile('tests/smoke/production.spec.ts', 'utf8');
  assert.match(smoke, /await runDeploymentSmoke\(/);
  assert.equal((smoke.match(/^test\(/gm) ?? []).length, 1);
  assert.match(smoke, /maxRedirects: 0/);
  assert.match(smoke, /expect\(response.status\(\)\)\.toBe\(200\)/);
  assert.match(smoke, /toContain\('text\/html'\)/);
  assert.match(smoke, /toMatch\(\/<html\/i\)/);
});

test('los tests de identidad y smoke se ejecutan desde el script Node de CI existente', async () => {
  const project = JSON.parse(await readFile('package.json', 'utf8'));
  for (const name of [
    'scripts/ops/__tests__/cash-create-idempotency.test.mjs',
    'scripts/ops/__tests__/start-migration-guard.node.mjs',
    'scripts/ci/__tests__/deployment-identity.node.mjs',
    'scripts/ci/__tests__/deployment-smoke.node.mjs',
  ]) assert.ok(project.scripts['test:node'].includes(name), name);
});
