import { beforeEach, describe, expect, it, vi } from 'vitest';

const mockRefresh = vi.hoisted(() => vi.fn());
vi.mock('@/features/auth/actions', () => ({ refreshSessionAction: mockRefresh }));

import { ActionError } from '@/lib/server-actions';
import { POST } from '../route';

beforeEach(() => vi.clearAllMocks());

describe('auth refresh route', () => {
  it('returns the rotated opaque token pair from the web refresh action', async () => {
    mockRefresh.mockResolvedValue({
      success: true,
      token: 'opaque-next-access',
      refreshToken: 'opaque-next-refresh',
    });

    const response = await POST();

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      success: true,
      token: 'opaque-next-access',
      refreshToken: 'opaque-next-refresh',
    });
    expect(mockRefresh).toHaveBeenCalledWith(undefined);
  });

  it('returns unauthorized for an expired session', async () => {
    mockRefresh.mockRejectedValue(new ActionError('Sesión expirada', 'SESSION_EXPIRED'));

    const response = await POST();

    expect(response.status).toBe(401);
    expect((await response.json()).error).toBe('Sesión expirada');
  });

  it('returns forbidden when the user is inactive', async () => {
    mockRefresh.mockRejectedValue(new ActionError('Usuario inactivo', 'USER_INACTIVE'));

    const response = await POST();

    expect(response.status).toBe(403);
  });
});
