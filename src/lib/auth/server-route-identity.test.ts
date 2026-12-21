import { beforeEach, describe, expect, it, vi } from 'vitest';

const fixturePendingSession = 'opaque-pending-session';
import { getProtectedRouteIdentity } from './server-route-identity';
import { ONBOARDING_SESSION_TENANT } from './session-scope';

const { getCurrentUser, cookie, lookup } = vi.hoisted(() => ({
  getCurrentUser: vi.fn(), cookie: vi.fn(), lookup: vi.fn(),
}));
vi.mock('next/headers', () => ({ cookies: async () => ({ get: cookie }) }));
vi.mock('@/lib/server-actions/get-current-user', () => ({ getCurrentUser }));
vi.mock('@/lib/prisma', () => ({ prisma: { session: { findUnique: lookup } } }));

describe('protected route waiting identity', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    getCurrentUser.mockResolvedValue(null);
    cookie.mockReturnValue({ value: fixturePendingSession });
  });

  it('uses an unexpired, onboarding-only Better Auth session and persisted approval state', async () => {
    lookup.mockResolvedValue({ id: 'pending-session' });
    await expect(getProtectedRouteIdentity()).resolves.toEqual({
      role: 'salesAgent', isActive: false, onboardingStatus: 'awaiting_sales_agent_approval',
    });
    expect(lookup).toHaveBeenCalledWith({
      where: {
        token: fixturePendingSession, activeTenantId: ONBOARDING_SESSION_TENANT,
        expiresAt: { gt: expect.any(Date) }, accessExpiresAt: { gt: expect.any(Date) },
        refreshExpiresAt: { gt: expect.any(Date) },
        user: { isActive: false, onboardingStatus: 'awaiting_sales_agent_approval' },
      },
      select: { id: true },
    });
  });

  it('does not recover an expired, revoked or no-longer-pending identity', async () => {
    lookup.mockResolvedValue(null);
    await expect(getProtectedRouteIdentity()).resolves.toBeNull();
    expect(lookup).toHaveBeenCalledTimes(1);
  });

  it('keeps normally authenticated identities without a second lookup', async () => {
    const identity = { role: 'admin', isActive: true };
    getCurrentUser.mockResolvedValue(identity);
    await expect(getProtectedRouteIdentity()).resolves.toEqual(identity);
    expect(lookup).not.toHaveBeenCalled();
  });
});
