export interface LegacyUserIdentityInput {
  userId: string;
  emailVerifiedAt: Date | null;
}

export interface BetterAuthUserIdentity {
  id: string;
  emailVerified: boolean;
}

/**
 * @description Adapta la identidad legacy de TCP a los campos requeridos por Better Auth.
 * @param {LegacyUserIdentityInput} legacy - ID y fecha legacy de verificación.
 * @returns {BetterAuthUserIdentity} Identidad estable y estado booleano de verificación.
 */
export function mapLegacyUserIdentity(
  legacy: LegacyUserIdentityInput,
): BetterAuthUserIdentity {
  return {
    id: legacy.userId,
    emailVerified: legacy.emailVerifiedAt !== null,
  };
}
