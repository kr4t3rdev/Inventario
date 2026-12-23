vi.mock('@/features/auth/services/credential-lock', () => ({
  withCredentialLock: vi.fn(async (_userId, operation) => operation((await import('@/lib/db/platform-prisma')).prismaPlatform)),
}));

import { beforeEach, describe, expect, it, vi } from 'vitest'

const fixtureProviderAccess = 'access-token';
import { NextRequest } from 'next/server'

const { findUnique, findUsers, create, createAccount, findAccount, upsertAccount, findSession, createSession, updateSession, getToken, userinfoGet, oauth2Client } = vi.hoisted(() => {
  const getToken = vi.fn()
  return {
    findUnique: vi.fn(),
    findUsers: vi.fn(),
    findAccount: vi.fn(),
    upsertAccount: vi.fn(),
    create: vi.fn(),
    createAccount: vi.fn(),
    findSession: vi.fn(),
    createSession: vi.fn(),
    updateSession: vi.fn(),
    getToken,
    userinfoGet: vi.fn(),
    oauth2Client: {
      getToken,
      setCredentials: vi.fn(),
    },
  }
})

vi.mock('googleapis', () => ({
  google: {
    auth: {
      OAuth2: vi.fn(() => oauth2Client),
    },
    oauth2: vi.fn(() => ({ userinfo: { get: userinfoGet } })),
  },
}))

vi.mock('@/lib/db/platform-prisma', () => ({
  prismaPlatform: {
    user: { findUnique, findMany: findUsers, create, update: vi.fn() },
    tenantMembership: { findFirst: vi.fn() },
    account: { create: createAccount, findUnique: findAccount, upsert: upsertAccount },
    $transaction: vi.fn(async (operation) => operation((await import('@/lib/db/platform-prisma')).prismaPlatform)),
    userSession: { create: vi.fn() },
    session: { findUnique: findSession, create: createSession, updateMany: updateSession, deleteMany: vi.fn() },
    userActivityLog: { create: vi.fn() },
  },
}))

vi.mock('bcryptjs', () => ({ default: { hash: vi.fn() } }))
vi.mock('@/lib/secrets', () => ({ getJwtSecret: vi.fn(() => 'test-secret') }))
vi.mock('@/lib/email', () => ({ sendEmailVerificationLink: vi.fn() }))
vi.mock('@/lib/auth/roles', () => ({ normalizeUserRole: vi.fn() }))
vi.mock('@/lib/auth/onboarding', () => ({ signOnboardingToken: vi.fn() }))
vi.mock('@/lib/auth-middleware', () => ({ resolveTenantContext: vi.fn() }))

import { GET } from './route'

const makeCallbackRequest = (options: { state?: string; cookieState?: string; origin?: string } = {}) => {
  const state = options.state ?? 'test-state';
  const cookieState = Object.hasOwn(options, 'cookieState') ? options.cookieState : state;
  const request = new NextRequest(
    `${options.origin ?? 'https://app.example.com'}/api/auth/google/callback?code=oauth-code&state=${encodeURIComponent(state)}`,
    {
      headers: cookieState
        ? { cookie: `google_oauth_state=${cookieState}; google_oauth_code_verifier=${'v'.repeat(43)}` }
        : undefined,
    },
  );
  return request;
};

describe('Google OAuth callback', () => {
  beforeEach(async () => {
    process.env.NEXT_PUBLIC_APP_URL = 'https://app.example.com'
    process.env.GOOGLE_CLIENT_ID = 'client-id'
    process.env.GOOGLE_CLIENT_SECRET = 'client-secret'
    process.env.GOOGLE_REDIRECT_URI = 'https://app.example.com/api/auth/google/callback'
    vi.clearAllMocks()
    getToken.mockResolvedValue({ tokens: { access_token: 'google-access-token' } })
    userinfoGet.mockResolvedValue({
      data: {
        id: 'google-user-123',
        email: 'nuevo@gmail.com',
        name: 'Nombre Google',
        given_name: 'Nombre',
        family_name: 'Google',
        verified_email: true,
      },
    })
    findUnique.mockResolvedValue(null)
    findUsers.mockResolvedValue([])
    findAccount.mockResolvedValue(null)
    upsertAccount.mockResolvedValue({ userId: "user-1" })
    create.mockResolvedValue({ userId: 'new-user', id: 'new-user', email: 'nuevo@gmail.com' })
    findSession.mockResolvedValue({
      id: 'session-id',
      token: fixtureProviderAccess,
      expiresAt: new Date(Date.now() + 60_000),
    })
    createSession.mockResolvedValue({ id: 'session-id' })
    updateSession.mockResolvedValue({ count: 1 })
    vi.mocked((await import('@/lib/auth/onboarding')).signOnboardingToken).mockReturnValue(
      'signed-onboarding-token',
    )
  })

  it('drops the reverse proxy internal port on OAuth error redirects', async () => {
    const response = await GET(makeCallbackRequest({
      origin: 'https://internal.example.com:8080', cookieState: undefined,
    }));
    expect(response.headers.get('location')).toBe(
      'https://app.example.com/login?error=oauth_state_invalid',
    );
    expect(getToken).not.toHaveBeenCalled();
  });

  it('preserves a non-default port explicitly configured for the public app', async () => {
    process.env.NEXT_PUBLIC_APP_URL = 'https://app.example.com:8443';
    const response = await GET(makeCallbackRequest({
      origin: 'https://internal.example.com:8080', cookieState: undefined,
    }));
    expect(response.headers.get('location')).toBe(
      'https://app.example.com:8443/login?error=oauth_state_invalid',
    );
  });

  it('rejects a missing PKCE verifier before exchanging the authorization code', async () => {
    const request = new NextRequest(
      'https://app.example.com/api/auth/google/callback?code=oauth-code&state=test-state',
      { headers: { cookie: 'google_oauth_state=test-state' } },
    );

    const response = await GET(request);

    expect(response.headers.get('location')).toContain('oauth_state_invalid');
    expect(getToken).not.toHaveBeenCalled();
  });

  it('exchanges the authorization code with the PKCE verifier', async () => {
    await GET(makeCallbackRequest());

    expect(getToken).toHaveBeenCalledWith({ code: 'oauth-code', codeVerifier: 'v'.repeat(43) });
  });

  it('does not log provider error details that may contain OAuth credentials', async () => {
    const logError = vi.spyOn(console, 'error').mockImplementation(() => {});
    getToken.mockRejectedValueOnce(new Error('oauth-code oauth-verifier client-secret'));

    try {
      const response = await GET(makeCallbackRequest());

      expect(response.headers.get('location')).toContain('callback_error');
      expect(logError.mock.calls.flat().join(' ')).not.toContain('oauth-code');
      expect(logError.mock.calls.flat().join(' ')).not.toContain('oauth-verifier');
      expect(logError.mock.calls.flat().join(' ')).not.toContain('client-secret');
    } finally {
      logError.mockRestore();
    }
  });

  it('rejects a missing OAuth state before exchanging the authorization code', async () => {
    const response = await GET(makeCallbackRequest({ state: 'missing-cookie', cookieState: undefined }));

    expect(response.headers.get('location')).toContain('oauth_state_invalid');
    expect(getToken).not.toHaveBeenCalled();
    expect(createSession).not.toHaveBeenCalled();
  });

  it('rejects mismatched OAuth state before exchanging the authorization code', async () => {
    const response = await GET(makeCallbackRequest({ state: 'request-state', cookieState: 'cookie-state' }));

    expect(response.headers.get('location')).toContain('oauth_state_invalid');
    expect(getToken).not.toHaveBeenCalled();
  });

  it('crea un único usuario OAuth verificado sin contraseña y abre onboarding', async () => {
    const response = await GET(makeCallbackRequest());
    const destination = new URL(response.headers.get('location')!);
    expect(destination.pathname).toBe('/onboarding');
    expect(destination.search).toBe('');
    expect(create).toHaveBeenCalledWith({ data: expect.objectContaining({
      name: 'Nombre Google', firstName: 'Nombre', lastName: 'Google',
      email: 'nuevo@gmail.com', googleId: 'google-user-123', password: null,
      emailVerified: true, isActive: false, onboardingStatus: 'selecting_user_type',
      role: 'regularUser',
    }) });
    expect(createAccount).toHaveBeenCalledWith({ data: expect.objectContaining({
      providerId: 'google', accountId: 'google-user-123', userId: 'new-user',
    }) });
    expect(response.headers.get('set-cookie')).toContain('onboarding_token=signed-onboarding-token');
    expect(createSession).not.toHaveBeenCalled();
  });

  it('rejects an unverified Google email without creating a session', async () => {
    userinfoGet.mockResolvedValueOnce({
      data: { id: 'google-user-123', email: 'nuevo@gmail.com', verified_email: false },
    });

    const response = await GET(makeCallbackRequest());

    expect(response.headers.get('location')).toContain('google_email_not_verified');
    expect(createSession).not.toHaveBeenCalled();
    expect(findUnique).not.toHaveBeenCalled();
  });

  it('rejects inactive existing users before creating a Better Auth session', async () => {
    findUnique.mockResolvedValue({
      userId: 'user-1',
      email: 'nuevo@gmail.com',
      name: 'Usuario',
      googleId: 'google-user-123',
      isActive: false,
      expiresAt: null,
      onboardingStatus: null,
      role: 'manager',
    });

    const response = await GET(makeCallbackRequest());

    expect(response.headers.get('location')).toContain('user_inactive');
    expect(createSession).not.toHaveBeenCalled();
  });

  it('allows a verified Google user to continue a legitimate mid-onboarding flow', async () => {
    findUnique.mockResolvedValue({
      userId: 'user-1',
      email: 'nuevo@gmail.com',
      name: 'Usuario',
      googleId: 'google-user-123',
      isActive: false,
      expiresAt: null,
      onboardingStatus: 'selecting_user_type',
      role: 'regularUser',
    });

    const response = await GET(makeCallbackRequest());
    const destination = new URL(response.headers.get('location')!);
    const setCookie = response.headers.get('set-cookie') ?? '';

    expect(response.status).toBe(307);
    expect(destination.pathname).toBe('/onboarding');
    expect(destination.search).toBe('');
    expect(createSession).not.toHaveBeenCalled();
    expect(setCookie).toContain('onboarding_token=signed-onboarding-token');
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('Path=/api/auth/onboarding');
    expect(setCookie).toContain('auth_token=; Path=/; Max-Age=0');
    expect(setCookie).toContain('refreshToken=; Path=/; Max-Age=0');
  });

  it('rejects a linked account when the Google subject does not match', async () => {
    findUnique.mockResolvedValue({
      userId: 'user-1',
      email: 'nuevo@gmail.com',
      name: 'Usuario',
      googleId: 'different-google-user',
      isActive: true,
      expiresAt: null,
      onboardingStatus: null,
      role: 'admin',
    });

    const response = await GET(makeCallbackRequest());

    expect(response.headers.get('location')).toContain('google_account_mismatch');
    expect(createSession).not.toHaveBeenCalled();
  });

  it('vincula correo local previamente verificado sin sustituir la contraseña', async () => {
    const local = {
      userId: 'user-1', email: 'Nuevo@gmail.com', name: 'Nombre original',
      googleId: null, isActive: true, expiresAt: null, onboardingStatus: null,
      emailVerifiedAt: new Date(), role: 'admin',
    };
    findUnique.mockResolvedValueOnce(null).mockResolvedValue(local);
    findUsers.mockResolvedValue([local]);
    const response = await GET(makeCallbackRequest());
    expect(new URL(response.headers.get('location')!).pathname).toBe('/auth-callback');
    expect(create).not.toHaveBeenCalled();
    expect(upsertAccount).toHaveBeenCalledWith(expect.objectContaining({
      create: expect.objectContaining({ providerId: 'google', accountId: 'google-user-123', userId: 'user-1' }),
      update: {},
    }));
    const { prismaPlatform } = await import('@/lib/db/platform-prisma');
    expect(prismaPlatform.user.update).toHaveBeenCalledWith({
      where: { userId: 'user-1' }, data: { googleId: 'google-user-123' },
    });
  });

  it('no vincula una cuenta local sin verificar ni crea otra identidad por correo', async () => {
    const local = {
      userId: 'user-1', email: 'nuevo@gmail.com', googleId: null,
      isActive: false, onboardingStatus: 'pending_email_verification', emailVerifiedAt: null,
      role: 'regularUser',
    };
    findUnique.mockResolvedValueOnce(null).mockResolvedValue(local);
    findUsers.mockResolvedValue([local]);
    const response = await GET(makeCallbackRequest());
    expect(response.headers.get('location')).toContain('google_link_verification_required');
    expect(upsertAccount).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
    expect(createSession).not.toHaveBeenCalled();
  });

  it('no auto-vincula un correo externo de Google sin prueba actual de propiedad', async () => {
    userinfoGet.mockResolvedValueOnce({ data: {
      id: 'google-user-123', email: 'external@example.com', verified_email: true, name: 'Nombre',
    } });
    const local = { userId: 'user-1', email: 'external@example.com', googleId: null,
      emailVerifiedAt: new Date(), isActive: true, role: 'admin', onboardingStatus: null };
    findUnique.mockResolvedValueOnce(null).mockResolvedValue(local);
    findUsers.mockResolvedValue([local]);
    const response = await GET(makeCallbackRequest());
    expect(response.headers.get('location')).toContain('google_link_verification_required');
    expect(upsertAccount).not.toHaveBeenCalled();
    expect(createSession).not.toHaveBeenCalled();
  });

  it('routes an approved worker with a stale onboarding status into the app', async () => {
    const { prismaPlatform } = await import('@/lib/db/platform-prisma');
    const { resolveTenantContext } = await import('@/lib/auth-middleware');
    findUnique.mockResolvedValue({
      userId: 'user-1', email: 'nuevo@gmail.com', googleId: 'google-user-123',
      isActive: true, expiresAt: null, onboardingStatus: 'awaiting_manager_approval', role: 'regularUser',
    });
    vi.mocked(prismaPlatform.tenantMembership.findFirst).mockResolvedValueOnce({ membershipId: 'membership-1' } as never);
    vi.mocked(resolveTenantContext).mockResolvedValueOnce({ tenantId: 'tenant-1' } as never);
    const response = await GET(makeCallbackRequest());
    expect(new URL(response.headers.get('location')!).pathname).toBe('/auth-callback');
    expect(createSession).toHaveBeenCalled();
  });

  it('creates a Better Auth session for an existing Google user', async () => {
    findUnique.mockResolvedValue({
      userId: 'user-1',
      email: 'nuevo@gmail.com',
      name: 'Usuario',
      googleId: 'google-user-123',
      isActive: true,
      expiresAt: null,
      onboardingStatus: null,
      role: 'admin',
    })
    const request = makeCallbackRequest({ origin: 'https://internal.example.com:8080' });

    const response = await GET(request)
    const destination = new URL(response.headers.get('location')!)
    expect(destination.origin).toBe('https://app.example.com')
    const sessionToken = createSession.mock.calls[0]?.[0].data.token as string | undefined;

    expect(response.status).toBe(307)
    expect(destination.pathname).toBe('/auth-callback')
    expect(destination.searchParams.has('token')).toBe(false)
    expect(destination.searchParams.has('refreshToken')).toBe(false)
    expect(sessionToken).toBeTruthy()
    expect(sessionToken).not.toContain('.')
    expect(createSession).toHaveBeenCalledWith({
      data: expect.objectContaining({ userId: 'user-1', token: expect.any(String) }),
    })
    expect(updateSession).toHaveBeenCalledWith({
      where: expect.objectContaining({ id: 'session-id' }),
      data: expect.objectContaining({
        activeTenantId: null, mobileRefreshTokenHash: expect.any(String),
        accessExpiresAt: expect.any(Date), refreshExpiresAt: expect.any(Date),
      }),
    })
    expect(response.headers.get('set-cookie')).toContain(`auth_token=${sessionToken}`)
    expect(response.headers.get('set-cookie')).toContain('google_oauth_state=;')
    expect(response.headers.get('set-cookie')).toContain('Max-Age=0')
  })
})
