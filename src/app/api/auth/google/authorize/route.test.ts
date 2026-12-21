import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const { generateAuthUrl } = vi.hoisted(() => ({ generateAuthUrl: vi.fn() }));

vi.mock('googleapis', () => ({
  google: {
    auth: {
      OAuth2: vi.fn(() => ({ generateAuthUrl })),
    },
  },
}));

import { GET } from './route';

describe('Google OAuth authorize route', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.GOOGLE_CLIENT_ID = 'client-id';
    process.env.GOOGLE_CLIENT_SECRET = 'client-secret';
    process.env.GOOGLE_REDIRECT_URI = 'https://app.example.com/api/auth/google/callback';
    generateAuthUrl.mockReturnValue('https://accounts.google.com/o/oauth2/auth');
  });

  it('fails closed when Google credentials are missing', async () => {
    vi.stubEnv('GOOGLE_CLIENT_SECRET', '');

    const response = await GET(new NextRequest('https://app.example.com/api/auth/google/authorize'));

    expect(response.status).toBe(503);
    expect(generateAuthUrl).not.toHaveBeenCalled();
  });

  it('binds an unpredictable state to an HttpOnly callback-scoped cookie', async () => {
    const response = await GET(new NextRequest('https://app.example.com/api/auth/google/authorize'));
    const location = new URL(response.headers.get('location')!);
    const cookie = response.headers.get('set-cookie') ?? '';
    const oauthOptions = generateAuthUrl.mock.calls[0]?.[0];

    expect(location.origin).toBe('https://accounts.google.com');
    expect(oauthOptions.state).toBeTruthy();
    expect(oauthOptions.code_challenge).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(oauthOptions.code_challenge_method).toBe('S256');
    expect(cookie).toContain(`google_oauth_state=${oauthOptions.state}`);
    expect(cookie).toMatch(/google_oauth_code_verifier=[A-Za-z0-9_-]{43}/);
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('SameSite=lax');
    expect(cookie).toContain('Path=/api/auth/google/callback');
    expect(cookie).toContain('Max-Age=600');
  });
});
