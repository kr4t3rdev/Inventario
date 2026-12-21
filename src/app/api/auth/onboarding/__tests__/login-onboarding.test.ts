import { beforeEach, describe, expect, it, vi } from 'vitest';

const fixtureInput = 'synthetic-password';
import { NextRequest } from 'next/server';

const mockLogin = vi.hoisted(() => vi.fn());
vi.mock('@/features/auth/services/auth-service', () => ({ AuthService: { login: mockLogin } }));

import { POST } from '../../login/route';

const tokens = {
  accessToken: 'opaque-access-token',
  refreshToken: 'opaque-refresh-token',
  accessTokenMaxAge: 1800,
  refreshTokenMaxAge: 3600,
};

function request() {
  return new NextRequest('http://localhost/api/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'onboarding@example.test', password: fixtureInput }),
  });
}

beforeEach(() => vi.clearAllMocks());

describe('login con estados onboarding', () => {
  it('mantiene status y destino del usuario en onboarding sin exponer tokens en JSON', async () => {
    mockLogin.mockResolvedValue({
      user: { userId: 'user-1', isActive: false, onboardingStatus: 'selecting_user_type' },
      tokens,
      redirectTo: '/onboarding',
      onboardingToken: 'opaque-onboarding-token',
    });

    const response = await POST(request());
    const data = await response.json();

    expect(response.status).toBe(200);
    expect(data.user.onboardingStatus).toBe('selecting_user_type');
    expect(data.redirectTo).toBe('/onboarding');
    expect(data.onboardingToken).toBe('opaque-onboarding-token');
    expect(data).not.toHaveProperty('token');
    expect(data).not.toHaveProperty('refreshToken');
  });

  it('conserva un onboardingStatus null para usuarios ya incorporados', async () => {
    mockLogin.mockResolvedValue({
      user: { userId: 'user-2', isActive: true, onboardingStatus: null },
      tokens,
      redirectTo: '/busy/dashboard',
    });

    const response = await POST(request());
    const data = await response.json();

    expect(response.status).toBe(200);
    expect(data.user.onboardingStatus).toBeNull();
  });

  it('mantiene a salesAgent pendiente dentro del onboarding', async () => {
    mockLogin.mockResolvedValue({
      user: { userId: 'user-3', role: 'salesAgent', onboardingStatus: 'awaiting_sales_agent_approval' },
      tokens,
      redirectTo: '/onboarding',
      onboardingToken: 'opaque-onboarding-token',
    });

    const response = await POST(request());
    const data = await response.json();

    expect(response.status).toBe(200);
    expect(data.user.onboardingStatus).toBe('awaiting_sales_agent_approval');
    expect(data.redirectTo).toBe('/onboarding');
  });
});
