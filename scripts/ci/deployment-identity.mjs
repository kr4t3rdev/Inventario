import { setTimeout as delay } from 'node:timers/promises';

const fullSha = (sha) => typeof sha === 'string' && /^[a-f0-9]{40}$/.test(sha);
const environment = (value) => ['staging', 'production'].includes(value);

async function readWithTimeout(readHealth, timeoutMs) {
  const controller = new AbortController();
  let timer;
  try {
    const response = await Promise.race([
      Promise.resolve().then(() => readHealth(controller.signal)).then((reply) => ({ reply })),
      new Promise((resolve) => {
        timer = setTimeout(() => {
          resolve({ reason: 'timeout' });
          controller.abort();
        }, timeoutMs);
      }),
    ]);
    return response;
  } catch {
    return { reason: 'unavailable' };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Confirma identidad antes de ejecutar cualquier otra comprobación del despliegue.
 * readHealth(signal) es un lector inyectado: devuelve { statusCode, body }.
 * Este módulo no conoce hosts ni realiza conexiones; cada intento tiene un límite.
 */
export async function waitForDeploymentIdentity({
  expectedEnvironment, expectedSha, readHealth, maxAttempts = 5,
  attemptTimeoutMs = 5000, intervalMs = 1000, wait = delay,
} = {}) {
  if (!environment(expectedEnvironment) || !fullSha(expectedSha) ||
    typeof readHealth !== 'function' || typeof wait !== 'function' ||
    !Number.isSafeInteger(maxAttempts) || maxAttempts < 1 ||
    !Number.isSafeInteger(attemptTimeoutMs) || attemptTimeoutMs < 1 || attemptTimeoutMs > 2_147_483_647 ||
    !Number.isSafeInteger(intervalMs) || intervalMs < 0 || intervalMs > 2_147_483_647) {
    throw new TypeError('Explicit deployment environment, full SHA and valid retry limits required');
  }

  let observedEnvironment = 'unknown';
  let observedSha = 'unknown';
  let reason = 'unavailable';
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const { reply, reason: readError } = await readWithTimeout(readHealth, attemptTimeoutMs);
    const body = reply?.body;
    observedEnvironment = environment(body?.deploymentEnvironment) ? body.deploymentEnvironment : 'unknown';
    observedSha = fullSha(body?.deploymentSha) ? body.deploymentSha : 'unknown';
    if (readError || reply?.statusCode !== 200) reason = readError || 'unavailable';
    else if (body?.status !== 'healthy') reason = 'unhealthy';
    else if (observedEnvironment !== expectedEnvironment || observedSha !== expectedSha) reason = 'mismatch';
    else return { deploymentEnvironment: observedEnvironment, deploymentSha: observedSha };

    if (attempt < maxAttempts) await wait(intervalMs);
  }

  throw new Error(
    `Deployment identity not confirmed after ${maxAttempts} attempts: ` +
    `expected ${expectedEnvironment}@${expectedSha}; observed ${observedEnvironment}@${observedSha}; ${reason}`,
  );
}
