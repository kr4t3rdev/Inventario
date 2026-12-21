import { beforeEach, describe, expect, it, vi } from 'vitest';
import { canPromptReviewAction } from './actions';

const mocks = vi.hoisted(() => ({
  review: vi.fn(), prompt: vi.fn(), session: vi.fn(), legacy: vi.fn(),
}));
vi.mock('@/lib/prisma', () => ({
  prisma: {
    review: { findUnique: mocks.review }, reviewPrompt: { findFirst: mocks.prompt },
    session: { findFirst: mocks.session }, userSession: { findFirst: mocks.legacy },
  },
}));
vi.mock('@/lib/server-actions', () => ({
  withAction: (handler: unknown) => handler,
  ActionError: class extends Error {},
}));
vi.mock('@/lib/services/tenant-scope', () => ({
  requireTenant: (identity: { tenantId: string }) => identity.tenantId,
}));
vi.mock('@/lib/services/plan-pricing', () => ({ getReferralPrice: vi.fn() }));

const check = canPromptReviewAction as unknown as
  (input: unknown, user: { userId: string; tenantId: string }) => Promise<{ canPrompt: boolean }>;
const user = { userId: 'user-1', tenantId: 'company-1' };

describe('review prompt session activity', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.review.mockResolvedValue(null);
    mocks.prompt.mockResolvedValue(null);
    mocks.session.mockResolvedValue({ id: 'recent-session' });
  });

  it('uses current Better Auth activity for the authenticated user and company', async () => {
    await expect(check(undefined, user)).resolves.toEqual({ canPrompt: true });
    expect(mocks.session).toHaveBeenCalledWith({
      where: {
        userId: user.userId, activeTenantId: user.tenantId,
        expiresAt: { gt: expect.any(Date) }, refreshExpiresAt: { gt: expect.any(Date) },
        updatedAt: { gt: expect.any(Date) },
      },
      select: { id: true },
    });
    expect(mocks.legacy).not.toHaveBeenCalled();
  });

  it('does not show a prompt without recent current-session activity', async () => {
    mocks.session.mockResolvedValue(null);
    await expect(check(undefined, user)).resolves.toEqual({ canPrompt: false });
  });
});
