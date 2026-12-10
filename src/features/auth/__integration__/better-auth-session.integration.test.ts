import { randomBytes, randomUUID } from 'node:crypto';
import bcrypt from 'bcryptjs';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { authenticateUser } from '@/lib/auth-middleware';
import { auth } from '@/lib/better-auth';
import { prisma } from '@/lib/prisma';

const TEST_DATABASE = 'tcp_test_better_auth_app_1794607235';
const USER_ID = 'better-auth-integration-user';
const EMAIL = 'better-auth-integration@example.test';
const PASSWORD = 'Synthetic-Better-Auth-password-42';

/**
 * @description Verifica el inicio de sesión Better Auth sobre el modelo User legado.
 * @returns {Promise<void>} Completa al confirmar la identidad y sesión persistidas.
 */
describe('Better Auth session compatibility', () => {
  beforeAll(async () => {
    const rows = await prisma.$queryRaw<Array<{ name: string }>>`
      SELECT current_database() AS name
    `;
    if (rows[0]?.name !== TEST_DATABASE) {
      throw new Error(`Refusing Better Auth integration writes to ${rows[0]?.name}`);
    }
  });

  afterAll(async () => {
    await prisma.user.deleteMany({ where: { userId: USER_ID } });
  });

  it('authenticates a legacy identity and persists the same User.userId in the session', async () => {
    const passwordHash = await bcrypt.hash(PASSWORD, 4);
    await prisma.user.create({
      data: {
        userId: USER_ID,
        name: 'Synthetic Better Auth User',
        email: EMAIL,
        password: passwordHash,
        emailVerifiedAt: new Date(),
        emailVerified: true,
      },
    });
    const account = await prisma.account.findUnique({
      where: { providerId_accountId: { providerId: 'credential', accountId: USER_ID } },
    });
    const result = await auth.api.signInEmail({ body: { email: EMAIL, password: PASSWORD } });
    const session = await prisma.session.findUnique({ where: { token: result.token } });
    const user = await prisma.user.findUnique({ where: { userId: USER_ID } });

    expect(account?.password).toBe(passwordHash);
    expect(user?.id).toBe(USER_ID);
    expect(result.token.split('.')).toHaveLength(1);
    expect(result.user.id).toBe(USER_ID);
    expect(session?.userId).toBe(USER_ID);
    expect(session?.mobileRefreshTokenHash).toBeNull();

    const request = new NextRequest(
      new Request('http://localhost/api/mobile/v1/auth/me', {
        headers: { authorization: `Bearer ${result.token}` },
      }),
    );
    const authenticated = await authenticateUser(request);
    expect('status' in authenticated).toBe(false);
    if (!('status' in authenticated)) {
      expect(authenticated.user.userId).toBe(USER_ID);
    }

    const resetHash = await bcrypt.hash('Synthetic-reset-password-43', 4);
    await prisma.account.update({
      where: { providerId_accountId: { providerId: 'credential', accountId: USER_ID } },
      data: { password: resetHash },
    });
    await expect(
      prisma.user.findUniqueOrThrow({ where: { userId: USER_ID } }).then((row) => row.password)
    ).resolves.toBe(resetHash);

    const legacyUpdateHash = await bcrypt.hash('Synthetic-legacy-password-44', 4);
    await prisma.user.update({ where: { userId: USER_ID }, data: { password: legacyUpdateHash } });
    await expect(
      prisma.account.findUniqueOrThrow({
        where: { providerId_accountId: { providerId: 'credential', accountId: USER_ID } },
      }).then((row) => row.password)
    ).resolves.toBe(legacyUpdateHash);

    const oauthStyleToken = randomBytes(32).toString('base64url');
    await prisma.session.create({
      data: {
        id: randomUUID(),
        userId: USER_ID,
        token: oauthStyleToken,
        expiresAt: new Date(Date.now() + 60_000),
      },
    });
    const oauthStyleSession = await auth.api.getSession({
      headers: new Headers({ authorization: `Bearer ${oauthStyleToken}` }),
    });
    expect(oauthStyleSession?.user.id).toBe(USER_ID);
  });
});
