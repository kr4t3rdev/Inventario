import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getAuthenticatedContext } from './client';
import { getCurrentUser } from '@/lib/server-actions/get-current-user';

vi.mock('@/lib/server-actions/get-current-user', () => ({ getCurrentUser: vi.fn() }));

describe('getAuthenticatedContext', () => {
  beforeEach(() => vi.resetAllMocks());

  it('rejects a missing, expired, revoked or inactive session', async () => {
    vi.mocked(getCurrentUser).mockResolvedValue(null);
    await expect(getAuthenticatedContext()).rejects.toMatchObject({ status: 401 });
  });

  it('returns the validated current user and tenant context', async () => {
    vi.mocked(getCurrentUser).mockResolvedValue({
      userId: 'user-123', name: 'Test', email: 'test@example.test', role: 'admin',
      isActive: true, tenantId: 'tenant-1', tenantRole: 'manager',
    });
    await expect(getAuthenticatedContext()).resolves.toEqual({
      userId: 'user-123', tenantId: 'tenant-1', tenantRole: 'manager',
    });
  });

  it('does not invent a tenant when the current user has none', async () => {
    vi.mocked(getCurrentUser).mockResolvedValue({
      userId: 'user-123', name: 'Test', email: 'test@example.test', role: 'admin',
      isActive: true,
    });
    await expect(getAuthenticatedContext()).resolves.toEqual({ userId: 'user-123' });
  });
});
