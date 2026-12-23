import { beforeEach, describe, expect, it, vi } from 'vitest';

const fixtureInput = 'synthetic-password';
import { NextRequest } from 'next/server';

const mockLogin = vi.hoisted(() => vi.fn());
vi.mock('@/features/auth/services/auth-service', () => ({ AuthService: { login: mockLogin } }));

import { ActionError } from '@/lib/server-actions';
import { POST } from '../route';

const tokens = {
  accessToken: 'opaque-access-token',
  refreshToken: 'opaque-refresh-token',
  accessTokenMaxAge: 1800,
  refreshTokenMaxAge: 3600,
};
const user = { userId: 'user-1', email: 'user@example.com', role: 'regularUser' };

function makeRequest(
  body: unknown,
  headers: Record<string, string> = {},
): NextRequest {
  return new NextRequest('http://localhost/api/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mockLogin.mockResolvedValue({ user, tokens, redirectTo: '/busy/dashboard' });
});

describe('auth login route', () => {
  it('preserves the HTTP response contract and writes opaque auth cookies', async () => {
    const response = await POST(makeRequest(
      { email: 'user@example.com', password: fixtureInput },
      { 'x-tenant-id': 'tenant-1', 'user-agent': 'vitest' },
    ));
    const data = await response.json();

    expect(response.status).toBe(200);
    expect(data).toEqual({ user, redirectTo: '/busy/dashboard' });
    expect(data).not.toHaveProperty('token');
    expect(data).not.toHaveProperty('refreshToken');
    expect(mockLogin).toHaveBeenCalledWith({
      input: { email: 'user@example.com', password: fixtureInput },
      client: { tenantId: 'tenant-1', userAgent: 'vitest', ipAddress: null },
    });
    const cookies = response.headers.getSetCookie();
    expect(cookies).toEqual(expect.arrayContaining([
      expect.stringContaining('auth_token=opaque-access-token'),
      expect.stringContaining('refreshToken=opaque-refresh-token'),
      expect.stringContaining('onboarding_token=; Path=/api/auth/onboarding; Max-Age=0'),
    ]));
    expect(cookies.every((cookie) => cookie.includes('HttpOnly'))).toBe(true);
  });

  it('returns the stable onboarding response fields', async () => {
    mockLogin.mockResolvedValue({
      user: { ...user, onboardingStatus: 'selecting_user_type' },
      tokens,
      redirectTo: '/onboarding',
      onboardingToken: 'opaque-onboarding-token',
    });

    const response = await POST(makeRequest({ email: user.email, password: fixtureInput }));
    const data = await response.json();

    expect(response.status).toBe(200);
    expect(data.redirectTo).toBe('/onboarding');
    expect(data.onboardingToken).toBe('opaque-onboarding-token');
    expect(response.headers.getSetCookie()).toContainEqual(expect.stringContaining('onboarding_token=opaque-onboarding-token; Path=/api/auth/onboarding'));
  });

  it('maps an ActionError to the established status code', async () => {
    mockLogin.mockRejectedValue(new ActionError('No tienes una empresa activa', 'NO_TENANT'));

    const response = await POST(makeRequest({ email: user.email, password: fixtureInput }));

    expect(response.status).toBe(403);
    expect((await response.json()).code).toBe('NO_TENANT');
  });

  it('maps invalid input reported by AuthService to HTTP 400', async () => {
    mockLogin.mockRejectedValue(new ActionError('Datos inválidos', 'VALIDATION_ERROR'));

    const response = await POST(makeRequest({ email: 'invalid', password: '' }));

    expect(response.status).toBe(400);
    expect(mockLogin).toHaveBeenCalledWith({
      input: { email: 'invalid', password: '' },
      client: { tenantId: null, userAgent: null, ipAddress: null },
    });
  });
});
