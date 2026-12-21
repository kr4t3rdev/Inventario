/**
 * @description Pruebas del adaptador de login Server Action y su contrato de cookies.
 * @module features/auth/__tests__/actions.test
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mockCookieSet = vi.hoisted(() => vi.fn());
const mockCookieDelete = vi.hoisted(() => vi.fn());
const mockCookieGet = vi.hoisted(() => vi.fn());
const mockLogin = vi.hoisted(() => vi.fn());
const mockRefresh = vi.hoisted(() => vi.fn());

vi.mock('next/headers', () => ({
  cookies: vi.fn(() => ({ set: mockCookieSet, delete: mockCookieDelete, get: mockCookieGet })),
}));
vi.mock('@/features/auth/services/auth-service', () => ({
  AuthService: { login: mockLogin, refresh: mockRefresh },
}));

import { ActionError } from '@/lib/server-actions';
import { loginAction, refreshSessionAction } from '../actions';

const tokens = {
  accessToken: 'opaque-access-token',
  refreshToken: 'opaque-refresh-token',
  accessTokenMaxAge: 1800,
  refreshTokenMaxAge: 3600,
};
const user = {
  userId: 'user-1',
  name: 'Test User',
  email: 'test@example.com',
  role: 'admin',
  isActive: true,
};

beforeEach(() => {
  vi.clearAllMocks();
  mockLogin.mockResolvedValue({ user, tokens, redirectTo: '/admin' });
});

describe('refreshSessionAction', () => {
  it('rotates HttpOnly cookies without returning credentials to the client', async () => {
    mockCookieGet.mockReturnValue({ value: 'old-refresh' });
    mockRefresh.mockResolvedValue(tokens);

    const result = await refreshSessionAction(undefined);

    expect(result).toEqual({ success: true });
    expect(mockRefresh).toHaveBeenCalledWith({ refreshToken: 'old-refresh' });
    expect(mockCookieSet).toHaveBeenCalledWith(
      'auth_token', tokens.accessToken, expect.objectContaining({ httpOnly: true }),
    );
    expect(mockCookieSet).toHaveBeenCalledWith(
      'refreshToken', tokens.refreshToken, expect.objectContaining({ httpOnly: true }),
    );
  });

  it('does not clear cookies when a concurrent refresh loses the rotation race', async () => {
    mockCookieGet.mockReturnValue({ value: 'old-refresh' });
    mockRefresh.mockRejectedValue(new ActionError('Sesión expirada', 'SESSION_EXPIRED'));
    await expect(refreshSessionAction(undefined)).rejects.toMatchObject({ code: 'SESSION_EXPIRED' });
    expect(mockCookieDelete).not.toHaveBeenCalled();
  });

  it('does not clear cookies on a temporary server failure', async () => {
    mockCookieGet.mockReturnValue({ value: 'old-refresh' });
    mockRefresh.mockRejectedValue(new Error('database unavailable'));
    await expect(refreshSessionAction(undefined)).rejects.toThrow('database unavailable');
    expect(mockCookieDelete).not.toHaveBeenCalled();
  });
});

describe('loginAction', () => {
  it('delegates credentials to AuthService and writes both httpOnly cookies', async () => {
    const input = { email: 'test@example.com', password: 'password123' };
    const result = await loginAction(input);

    expect(result.success).toBe(true);
    expect(mockLogin).toHaveBeenCalledWith({ input });
    expect(mockCookieSet).toHaveBeenCalledWith(
      'auth_token',
      tokens.accessToken,
      expect.objectContaining({ httpOnly: true, path: '/', maxAge: 1800 }),
    );
    expect(mockCookieSet).toHaveBeenCalledWith(
      'refreshToken',
      tokens.refreshToken,
      expect.objectContaining({ httpOnly: true, path: '/', maxAge: 3600 }),
    );
    if (result.success) {
      expect(result.data).toEqual({ user, redirectTo: '/admin' });
      expect(result.data).not.toHaveProperty('token');
      expect(result.data).not.toHaveProperty('refreshToken');
    }
  });

  it('returns the service ActionError and does not write cookies', async () => {
    mockLogin.mockRejectedValue(new ActionError('Credenciales inválidas', 'INVALID_CREDENTIALS'));

    const result = await loginAction({ email: 'test@example.com', password: 'wrong' });

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error.code).toBe('INVALID_CREDENTIALS');
    expect(mockCookieSet).not.toHaveBeenCalled();
  });

  it('returns service validation errors without writing cookies', async () => {
    mockLogin.mockRejectedValue(new ActionError('Datos inválidos', 'VALIDATION_ERROR'));

    const result = await loginAction({ email: 'no-es-email', password: 'password123' });

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error.code).toBe('VALIDATION_ERROR');
    expect(mockLogin).toHaveBeenCalled();
    expect(mockCookieSet).not.toHaveBeenCalled();
  });

  it('normalizes unexpected service errors without leaking details', async () => {
    mockLogin.mockRejectedValue(new Error('database details'));

    const result = await loginAction({ email: 'test@example.com', password: 'password123' });

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.code).toBe('INTERNAL_ERROR');
      expect(result.error.message).not.toContain('database details');
    }
    expect(mockCookieSet).not.toHaveBeenCalled();
  });
});
