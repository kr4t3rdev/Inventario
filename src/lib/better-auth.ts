import { betterAuth } from 'better-auth';
import { prismaAdapter } from 'better-auth/adapters/prisma';
import { bearer } from 'better-auth/plugins';
import bcrypt from 'bcryptjs';
import { prismaPlatform } from '@/lib/db/platform-prisma';
import type { Prisma } from '@/generated/prisma';
import { getJwtSecret } from '@/lib/secrets';

const MOBILE_SESSION_TTL_SECONDS = 30 * 24 * 60 * 60;

/**
 * @description Autoridad Better Auth para sesiones y credenciales del servidor TCP.
 */
export function createTransactionalAuth(client: Prisma.TransactionClient) {
  return betterAuth({
  database: prismaAdapter(client, { provider: 'postgresql' }),
  baseURL: process.env.BETTER_AUTH_URL ?? 'http://localhost:3000',
  secret: getJwtSecret(),
  user: {
    fields: { image: 'avatar' },
    additionalFields: {
      // La columna legacy sigue siendo requerida; Better Auth usa Account.password.
      password: {
        type: 'string',
        required: false,
        input: false,
        returned: false,
      },
    },
  },
  session: {
    expiresIn: MOBILE_SESSION_TTL_SECONDS,
    additionalFields: {
      mobileRefreshTokenHash: {
        type: 'string',
        required: false,
        unique: true,
        input: false,
        returned: false,
      },
      activeTenantId: {
        type: 'string',
        required: false,
        input: false,
        returned: false,
      },
    },
  },
  emailAndPassword: {
    enabled: true,
    disableSignUp: true,
    // Legacy onboarding may authenticate before email verification completes.
    revokeSessionsOnPasswordReset: true,
    password: {
      hash: (password) => bcrypt.hash(password, 12),
      verify: ({ hash, password }) => bcrypt.compare(password, hash),
    },
  },
  plugins: [bearer()],
  });
}

export const auth = createTransactionalAuth(prismaPlatform);
