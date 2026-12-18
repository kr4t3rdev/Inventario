/** Reserved session marker. Tenant IDs normally use CUIDs; collisions deny access. */
export const ONBOARDING_SESSION_TENANT = '__tcp:onboarding-only__';
export const ACCESS_TTL_SECONDS = 15 * 60;
export const REFRESH_TTL_SECONDS = 30 * 24 * 60 * 60;
