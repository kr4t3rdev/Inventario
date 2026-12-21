import { beforeEach, describe, expect, it, vi } from 'vitest';

const fixtureAccess = 'opaque-next-access';

const mockRefresh = vi.hoisted(() => vi.fn());
vi.mock('@/features/auth/actions', () => ({ refreshSessionAction: mockRefresh }));

import { ActionError } from '@/lib/server-actions';
import { POST } from '../route';

beforeEach(() => vi.clearAllMocks());

describe('auth refresh route', () => {
  it('does not expose rotated credentials in the response body', async () => {
    mockRefresh.mockResolvedValue({
      success: true,
      token: fixtureAccess,
      refreshToken: 'opaque-next-refresh',
    });

    const response = await POST();

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ success: true });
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

  it('returns a generic server error for unexpected failures', async () => {
    mockRefresh.mockRejectedValue(new Error('database details'));
    const response = await POST();
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: 'Error interno del servidor' });
  });
});
