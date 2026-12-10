import { PrismaClient } from '@prisma/client';
import { betterAuth } from 'better-auth';
import { prismaAdapter } from 'better-auth/adapters/prisma';
import { bearer } from 'better-auth/plugins';
import bcrypt from 'bcryptjs';

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error('DATABASE_URL is required for the isolated PoC');

const secret = process.env.BETTER_AUTH_SECRET;
if (!secret) throw new Error('BETTER_AUTH_SECRET is required for the isolated PoC');

export const prisma = new PrismaClient({
  datasourceUrl: databaseUrl,
});

export const resetTokensForTest: string[] = [];

export const auth = betterAuth({
  database: prismaAdapter(prisma, { provider: 'postgresql' }),
  baseURL: 'http://localhost:4100',
  secret,
  session: {
    expiresIn: 30 * 24 * 60 * 60,
    additionalFields: {
      mobileRefreshTokenHash: {
        type: 'string',
        required: false,
        unique: true,
        input: false,
      },
    },
  },
  emailAndPassword: {
    enabled: true,
    disableSignUp: true,
    requireEmailVerification: true,
    revokeSessionsOnPasswordReset: true,
    sendResetPassword: async ({ token }) => {
      resetTokensForTest.push(token);
    },
    password: {
      hash: (password) => bcrypt.hash(password, 12),
      verify: ({ hash, password }) => bcrypt.compare(password, hash),
    },
  },
  plugins: [bearer()],
});
