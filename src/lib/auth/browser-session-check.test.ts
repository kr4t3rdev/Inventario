import { afterEach, expect, it, vi } from 'vitest';
import { checkBrowserSession } from './browser-session-check';

afterEach(() => vi.unstubAllGlobals());

it('shares a pending check in one tab and takes the browser-wide session lock', async () => {
  const request = vi.fn(async (_name: string, run: () => Promise<unknown>) => run());
  vi.stubGlobal('navigator', { locks: { request } });
  const fetch = vi.fn().mockResolvedValue(Response.json({ userId: 'synthetic' }));
  vi.stubGlobal('fetch', fetch);
  const checks = await Promise.all([checkBrowserSession(), checkBrowserSession()]);
  expect(request).toHaveBeenCalledOnce();
  expect(fetch).toHaveBeenCalledOnce();
  expect(checks.map(result => result.success)).toEqual([true, true]);
});

it('rechecks after a temporary failure without clearing the session', async () => {
  vi.stubGlobal('navigator', {});
  const fetch = vi.fn()
    .mockResolvedValueOnce(Response.json({ code: 'AUTH_RENEWAL_RETRY' }, { status: 503 }))
    .mockResolvedValueOnce(Response.json({ userId: 'synthetic' }));
  vi.stubGlobal('fetch', fetch);
  await expect(checkBrowserSession()).resolves.toMatchObject({ success: true, shouldClearState: false });
  expect(fetch).toHaveBeenCalledTimes(2);
});

it('confirms authentication loss before asking the caller to clear state', async () => {
  vi.stubGlobal('navigator', {});
  const fetch = vi.fn().mockImplementation(async () => Response.json({}, { status: 401 }));
  vi.stubGlobal('fetch', fetch);
  await expect(checkBrowserSession()).resolves.toMatchObject({ success: false, shouldClearState: true });
  expect(fetch).toHaveBeenCalledTimes(2);
});
