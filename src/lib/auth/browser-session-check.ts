import type { Usuario } from '@/app/models/model';
import { fetchClientAuthJson } from '@/lib/client-auth-fetch';

/** Browser-wide lock on the origin; no credentials leave HttpOnly cookies. */
export async function withBrowserSessionLock<T>(operation: () => Promise<T>): Promise<T> {
  const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
  return locks ? locks.request('financemdm:web-session', operation) : operation();
}

async function fetchSession() {
  const request = () => fetchClientAuthJson<Usuario>('/api/auth/me', { cache: 'no-store' });
  const result = await request();
  if (result.success) return result;
  if (result.status === 0 || result.status === 401 || result.status >= 500 ||
    result.error.code === 'AUTH_RENEWAL_RETRY') {
    await new Promise<void>(resolve => setTimeout(resolve, 150));
    return request();
  }
  return result;
}

let pending: ReturnType<typeof fetchSession> | undefined;

/** Same-tab coalescing, including browsers where Web Locks are unavailable. */
export function checkBrowserSession() {
  pending ??= withBrowserSessionLock(fetchSession).finally(() => { pending = undefined; });
  return pending;
}
