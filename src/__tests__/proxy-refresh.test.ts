// @vitest-environment node
import { NextRequest } from 'next/server';
import { beforeEach, expect, it, vi } from 'vitest';
import { proxy } from '@/proxy';
import { ActionError } from '@/lib/server-actions/types';

const { refresh, needsRenewal } = vi.hoisted(() => ({ refresh: vi.fn(), needsRenewal: vi.fn() }));
vi.mock('@/features/auth/services/auth-service', () => ({ AuthService: { refresh, needsRenewal } }));

beforeEach(() => {
  needsRenewal.mockReset().mockResolvedValue(true);
  refresh.mockReset().mockResolvedValue({
    accessToken: 'new-access', refreshToken: 'next-refresh',
    accessTokenMaxAge: 900, refreshTokenMaxAge: 2_592_000,
  });
});

it('shares one rotation and forwards cookies before protected rendering', async () => {
  const responses = await Promise.all(['/busy/dashboard', '/api/auth/me'].map(path =>
    proxy(new NextRequest(`https://example.test${path}`, {
      headers: { cookie: 'refreshToken=previous' },
    })),
  ));
  expect(refresh).toHaveBeenCalledTimes(1);
  for (const response of responses) {
    expect(response.headers.get('x-middleware-request-cookie')).toContain('auth_token=new-access');
    expect(response.cookies.get('auth_token')).toMatchObject({ httpOnly: true, maxAge: 900 });
    expect(response.cookies.get('refreshToken')).toMatchObject({
      value: 'next-refresh', httpOnly: true, maxAge: 2_592_000,
    });
  }
});

it('never substitutes browser credentials for mobile or bearer requests', async () => {
  for (const path of ['/api/mobile/v1/auth/me', '/api/auth/refresh', '/api/auth/logout']) {
    await proxy(new NextRequest(`https://example.test${path}`, {
      headers: { cookie: 'refreshToken=previous' },
    }));
  }
  await proxy(new NextRequest('https://example.test/api/products', {
    headers: { cookie: 'refreshToken=previous', authorization: 'Bearer expired' },
  }));
  expect(refresh).not.toHaveBeenCalled();
});

it('coalesces stale-cookie checks and retries renewal before forwarding a Server Action once', async () => {
  refresh.mockRejectedValueOnce(new Error('temporary database failure'));
  const requests = [new NextRequest('https://example.test/busy/dashboard', {
    method: 'POST', body: 'synthetic-action-body',
    headers: { cookie: 'auth_token=old; refreshToken=previous', origin: 'https://example.test', 'next-action': 'test-action' },
  }), new NextRequest('https://example.test/busy/dashboard', {
    headers: { cookie: 'auth_token=old; refreshToken=previous' },
  })];
  const [action, page] = await Promise.all(requests.map(proxy));
  expect(needsRenewal).toHaveBeenCalledTimes(1);
  expect(refresh).toHaveBeenCalledTimes(2);
  expect(action.headers.get('x-middleware-request-next-action')).toBe('test-action');
  expect(action.headers.get('x-middleware-request-cookie')).toContain('auth_token=new-access');
  expect(page.cookies.get('auth_token')?.value).toBe('new-access');
  expect(await requests[0].text()).toBe('synthetic-action-body');
});

it('does not forward mutations or clear cookies when another worker wins', async () => {
  refresh.mockRejectedValue(new ActionError('Sesión en renovación', 'SESSION_RENEWAL_RACE'));
  const response = await proxy(new NextRequest('https://example.test/busy/dashboard', {
    method: 'POST', headers: { cookie: 'refreshToken=previous', 'next-action': 'test-action' },
  }));
  expect(response.status).toBe(409);
  expect(response.headers.get('cache-control')).toBe('private, no-store');
  expect(response.headers.get('set-cookie')).toBeNull();
  expect(response.headers.get('x-middleware-next')).toBeNull();
});

it('does not rotate a session on public health checks', async () => {
  await proxy(new NextRequest('https://example.test/api/health', {
    headers: { cookie: 'refreshToken=previous' },
  }));
  expect(refresh).not.toHaveBeenCalled();
});
