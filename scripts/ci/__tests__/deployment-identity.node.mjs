import { test } from 'node:test';
import assert from 'node:assert/strict';
import { waitForDeploymentIdentity } from '../deployment-identity.mjs';

const expectedSha = 'a'.repeat(40);
const expectedEnvironment = 'staging';
const ok = {
  statusCode: 200,
  body: { status: 'healthy', deploymentEnvironment: expectedEnvironment, deploymentSha: expectedSha },
};
const old = { ...ok, body: { ...ok.body, deploymentSha: 'b'.repeat(40) } };
const other = { ...ok, body: { ...ok.body, deploymentEnvironment: 'production' } };

const fixture = (readHealth, overrides = {}) => ({
  expectedEnvironment, expectedSha, readHealth, maxAttempts: 3,
  intervalMs: 0, attemptTimeoutMs: 1000, wait: async () => {}, ...overrides,
});

test('confirma revisión exacta antes de permitir siguientes comprobaciones', async () => {
  let reads = 0;
  const result = await waitForDeploymentIdentity(fixture(async () => { reads++; return ok; }));
  assert.deepEqual(result, { deploymentEnvironment: expectedEnvironment, deploymentSha: expectedSha });
  assert.equal(reads, 1);
});

test('espera convergencia sin aceptar SHA anterior ni otro entorno', async () => {
  const replies = [old, other, ok];
  const pauses = [];
  const result = await waitForDeploymentIdentity(fixture(async () => replies.shift(), {
    intervalMs: 200, wait: async (ms) => pauses.push(ms),
  }));
  assert.equal(result.deploymentSha, expectedSha);
  assert.deepEqual(pauses, [200, 200]);
  assert.equal(replies.length, 0);
});

test('no continúa con lecturas posteriores si la identidad no converge', async () => {
  let downstream = 0;
  let reads = 0;
  await assert.rejects(async () => {
    await waitForDeploymentIdentity(fixture(async () => { reads++; return old; }));
    downstream++;
  }, /identity.*3 attempts.*staging@a{40}.*staging@b{40}/i);
  assert.equal(reads, 3);
  assert.equal(downstream, 0);
});

for (const [name, reply] of [
  ['HTTP incorrecto', { ...ok, statusCode: 503 }],
  ['salud incorrecta', { ...ok, body: { ...ok.body, status: 'unhealthy' } }],
  ['identidad ausente', { ...ok, body: { status: 'healthy' } }],
]) {
  test(`rechaza ${name}`, async () => {
    await assert.rejects(waitForDeploymentIdentity(fixture(async () => reply, { maxAttempts: 1 })),
      /identity not confirmed/i);
  });
}

test('recupera un fallo transitorio de lectura', async () => {
  let reads = 0;
  const result = await waitForDeploymentIdentity(fixture(async () => {
    if (++reads === 1) throw new Error('mensaje que no debe aparecer en diagnóstico');
    return ok;
  }));
  assert.equal(result.deploymentSha, expectedSha);
  assert.equal(reads, 2);
});

test('limita cada intento y no publica el mensaje interno del lector', async () => {
  let signal;
  await assert.rejects(waitForDeploymentIdentity(fixture(async (value) => {
    signal = value;
    return new Promise(() => {});
  }, { maxAttempts: 1, attemptTimeoutMs: 10 })), /timeout/);
  assert.equal(signal.aborted, true);
  await assert.rejects(waitForDeploymentIdentity(fixture(async () => {
    throw new Error('contenido privado sintético');
  }, { maxAttempts: 1 })), (error) => {
    assert.doesNotMatch(error.message, /contenido privado sintético/);
    assert.match(error.message, /unavailable/);
    return true;
  });
});

test('rechaza configuración incompleta antes de hacer lecturas', async () => {
  let reads = 0;
  const read = async () => { reads++; return ok; };
  for (const invalid of [{ expectedSha: 'abc123' }, { expectedEnvironment: '' }, { maxAttempts: 0 }]) {
    await assert.rejects(waitForDeploymentIdentity(fixture(read, invalid)), TypeError);
  }
  assert.equal(reads, 0);
});
