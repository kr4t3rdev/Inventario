import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { createMobileSessionBridge } from '../mobile-session-bridge';

const now = new Date('2026-11-14T12:00:00.000Z');
const session = {
  id: 'session-1',
  token: 'better-auth-access-token',
  expiresAt: new Date(now.getTime() + 60_000),
};

function hash(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

describe('createMobileSessionBridge', () => {
  it('caps access at 15 minutes independently of refresh on login, switch and refresh', async () => {
    const expiresAt = new Date(now.getTime() + 2_592_000_000);
    const updateMany = vi.fn().mockResolvedValue({ count: 1 });
    const bridge = createMobileSessionBridge({
      findUnique: vi.fn().mockResolvedValue({ ...session, expiresAt }),
      updateMany,
    }, { now: () => now });
    for (const pair of [
      await bridge.issue(session.token),
      await bridge.rotateAccess(session.token, 'tenant-2'),
      await bridge.refresh('refresh'),
    ]) {
      expect(pair.accessToken.expiresInSeconds).toBe(900);
      expect(pair.refreshToken.expiresInSeconds).toBe(2_592_000);
    }
    for (const [update] of updateMany.mock.calls) {
      expect(update.data.accessExpiresAt).toEqual(new Date(now.getTime() + 900_000));
    }
  });
  it('issues a refresh token hash without persisting the raw token', async () => {
    const updateMany = vi.fn().mockResolvedValue({ count: 1 });
    const bridge = createMobileSessionBridge(
      {
        findUnique: vi.fn().mockResolvedValue(session),
        updateMany,
      },
      { now: () => now, createToken: () => 'refresh-secret' },
    );

    const pair = await bridge.issue(session.token);

    expect(pair).toEqual({
      accessToken: { token: session.token, expiresInSeconds: 60 },
      refreshToken: { token: 'refresh-secret', expiresInSeconds: 60 },
    });
    expect(updateMany).toHaveBeenCalledWith({
      where: { id: session.id, token: session.token, expiresAt: { gt: now } },
      data: {
        mobileRefreshTokenHash: hash('refresh-secret'), updatedAt: now,
        accessExpiresAt: session.expiresAt,
      },
    });
  });

  it('rejects refresh-token replay when its conditional rotation loses the race', async () => {
    const updateMany = vi.fn().mockResolvedValue({ count: 0 });
    const bridge = createMobileSessionBridge(
      { findUnique: vi.fn(), updateMany },
      { now: () => now, createToken: vi.fn().mockReturnValueOnce('next-access').mockReturnValueOnce('next-refresh') },
    );

    await expect(bridge.refresh('already-used-refresh')).rejects.toThrow(
      'El token de actualización no es válido',
    );
    expect(updateMany).toHaveBeenCalledWith({
      where: {
        mobileRefreshTokenHash: hash('already-used-refresh'),
        expiresAt: { gt: now },
      },
      data: {
        token: 'next-access',
        accessExpiresAt: new Date(now.getTime() + 900_000),
        mobileRefreshTokenHash: hash('next-refresh'),
        expiresAt: new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000),
        updatedAt: now,
      },
    });
  });

  it('rotates the access token and persists the selected tenant', async () => {
    const updateMany = vi.fn().mockResolvedValue({ count: 1 });
    const bridge = createMobileSessionBridge(
      {
        findUnique: vi.fn().mockResolvedValue(session),
        updateMany,
      },
      {
        now: () => now,
        createToken: vi.fn().mockReturnValueOnce('next-access').mockReturnValueOnce('next-refresh'),
      },
    );

    const pair = await bridge.rotateAccess(session.token, 'tenant-2');

    expect(pair).toEqual({
      accessToken: { token: 'next-access', expiresInSeconds: 60 },
      refreshToken: { token: 'next-refresh', expiresInSeconds: 60 },
    });
    expect(updateMany).toHaveBeenCalledWith({
      where: {
        id: session.id, token: session.token, expiresAt: { gt: now },
        accessExpiresAt: { gt: now },
      },
      data: {
        accessExpiresAt: session.expiresAt,
        token: 'next-access',
        mobileRefreshTokenHash: hash('next-refresh'),
        updatedAt: now,
        activeTenantId: 'tenant-2',
      },
    });
  });

  it('rejects expired Better Auth sessions before issuing refresh credentials', async () => {
    const updateMany = vi.fn();
    const bridge = createMobileSessionBridge(
      {
        findUnique: vi.fn().mockResolvedValue({ ...session, expiresAt: now }),
        updateMany,
      },
      { now: () => now, createToken: () => 'unused' },
    );

    await expect(bridge.issue(session.token)).rejects.toThrow(
      'La sesión de autenticación no es válida',
    );
    expect(updateMany).not.toHaveBeenCalled();
  });
});
