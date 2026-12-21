/** Reserved session marker. Tenant IDs normally use CUIDs; collisions deny access. */
export const ONBOARDING_SESSION_TENANT = '__tcp:onboarding-only__';
export const ACCESS_TTL_SECONDS = 15 * 60;
export const REFRESH_TTL_SECONDS = 30 * 24 * 60 * 60;

/** Mantiene la política de vigencia de login al usar una sesión existente. */
export function isAccountAccessExpired(
  user: { role: string; expiresAt: Date | null },
  now = new Date(),
): boolean {
  return user.role !== 'admin' && Boolean(user.expiresAt && user.expiresAt <= now);
}

/** Common persisted access predicate; the provider's session alone is insufficient. */
export function activeSessionAccess(token: string, now = new Date()) {
  return {
    token,
    accessExpiresAt: { gt: now },
    refreshExpiresAt: { gt: now },
    expiresAt: { gt: now },
  };
}
