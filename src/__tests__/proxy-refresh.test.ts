// @vitest-environment node
import { NextRequest } from 'next/server';
import { beforeEach, expect, it, vi } from 'vitest';
import { proxy } from '@/proxy';

const refresh = vi.hoisted(() => vi.fn());
vi.mock('@/features/auth/services/auth-service', () => ({ AuthService: { refresh } }));

beforeEach(() => {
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
