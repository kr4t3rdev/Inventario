import { test, expect } from '@playwright/test';
import { runDeploymentSmoke } from '../../scripts/ci/deployment-smoke.mjs';

const expectedDeploymentEnvironment = process.env.EXPECTED_DEPLOYMENT_ENVIRONMENT;
const expectedDeploymentSha = process.env.EXPECTED_DEPLOYMENT_SHA;

if (!expectedDeploymentEnvironment || !expectedDeploymentSha) {
  throw new Error(
    'EXPECTED_DEPLOYMENT_ENVIRONMENT y EXPECTED_DEPLOYMENT_SHA son obligatorios.',
  );
}

test('deployment identity matches before public smoke GET checks', async ({ request }) => {
  await runDeploymentSmoke({
    expectedEnvironment: expectedDeploymentEnvironment,
    expectedSha: expectedDeploymentSha,
    maxAttempts: 3,
    attemptTimeoutMs: 5000,
    intervalMs: 1000,
    readHealth: async () => {
      const response = await request.get('/api/health', { maxRedirects: 0, timeout: 4000 });
      return { statusCode: response.status(), body: await response.json() };
    },
    // HTTP-only public checks: no browser scripts, login, storage state or mutations.
    readPublic: async (path) => {
      await test.step(`public smoke GET ${path}`, async () => {
        const response = await request.get(path, { maxRedirects: 0, timeout: 5000 });
        expect(response.status()).toBe(200);
        expect(response.headers()['content-type']).toContain('text/html');
        expect(await response.text()).toMatch(/<html/i);
      });
    },
  });
});
