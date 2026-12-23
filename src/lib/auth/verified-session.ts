/** Request-local association, never serialized in a public user payload. */
const verifiedSessions = new WeakMap<object, string>();

export function bindVerifiedSession<T extends object>(user: T, sessionId: string): T {
  verifiedSessions.set(user, sessionId);
  return user;
}

export function getVerifiedSessionId(user: object): string | undefined {
  return verifiedSessions.get(user);
}
