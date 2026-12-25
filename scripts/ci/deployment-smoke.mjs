import { waitForDeploymentIdentity } from './deployment-identity.mjs';

/**
 * @param {{
 *   expectedEnvironment: string,
 *   expectedSha: string,
 *   readHealth: (signal: AbortSignal) => Promise<{statusCode: number, body: unknown}>,
 *   readPublic: (path: string) => Promise<void>,
 *   maxAttempts?: number,
 *   attemptTimeoutMs?: number,
 *   intervalMs?: number,
 *   wait?: (ms: number) => Promise<unknown>,
 * }} options
 */
export async function runDeploymentSmoke({ readPublic, ...identityOptions }) {
  if (typeof readPublic !== 'function') throw new TypeError('Public reader required');
  await waitForDeploymentIdentity(identityOptions);
  for (const path of ['/', '/login']) await readPublic(path);
}
