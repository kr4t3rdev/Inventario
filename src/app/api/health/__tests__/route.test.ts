import { afterEach, describe, expect, it, vi } from 'vitest';

import { GET } from '../route';

describe('GET /api/health', () => {
  afterEach(() => {
    delete process.env.DEPLOYMENT_ENVIRONMENT;
    delete process.env.RAILWAY_GIT_COMMIT_SHA;
  });

  it('reports the explicit deployment environment', async () => {
    process.env.DEPLOYMENT_ENVIRONMENT = 'staging';
    process.env.RAILWAY_GIT_COMMIT_SHA = 'abc123';

    const response = await GET();
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.deploymentEnvironment).toBe('staging');
    expect(body.deploymentSha).toBe('abc123');
  });

  it('identifies liveness without claiming dependencies are ready', async () => {
    const response = await GET();
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toMatchObject({
      status: 'healthy', check: 'liveness', readiness: 'not_checked',
    });
  });

  it('reports failure without exposing internal error details', async () => {
    const uptime = vi.spyOn(process, 'uptime').mockImplementationOnce(() => {
      throw new Error('synthetic internal diagnostic');
    });
    try {
      const response = await GET();
      expect(response.status).toBe(503);
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect(await response.json()).toMatchObject({
        status: 'unhealthy', check: 'liveness', readiness: 'not_checked',
        error: 'Health check failed',
      });
    } finally {
      uptime.mockRestore();
    }
  });
});
