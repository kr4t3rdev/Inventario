/** Reserved session marker. Tenant IDs normally use CUIDs; collisions deny access. */
export const ONBOARDING_SESSION_TENANT = '__tcp:onboarding-only__';
export const ACCESS_TTL_SECONDS = 15 * 60;
export const REFRESH_TTL_SECONDS = 30 * 24 * 60 * 60;

/** Common persisted access predicate; the provider's session alone is insufficient. */
export function activeSessionAccess(token: string, now = new Date()) {
  return {
    token,
    accessExpiresAt: { gt: now },
    refreshExpiresAt: { gt: now },
    expiresAt: { gt: now },
  };
}
