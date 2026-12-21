import { randomUUID } from 'node:crypto';
import bcrypt from 'bcryptjs';
import { expect, it, vi } from 'vitest';
import { AuthService } from '@/features/auth/services/auth-service';
import { prismaPlatform } from '@/lib/db/platform-prisma';
import { assertDisposableDatabaseIdentity } from '../../../../scripts/ci/disposable-database.mjs';

it('authenticates through a persisted provider session without issuing a JWT access token', async () => {
  const [identity] = await prismaPlatform.$queryRaw<Array<{
    databaseName: string; roleName: string; serverPort: number;
  }>>`SELECT current_database() AS "databaseName", current_user AS "roleName",
       inet_server_port() AS "serverPort"`;
  assertDisposableDatabaseIdentity(identity, process.env);
  const userId = randomUUID();
  const email = userId + '@test.invalid';
  const fixtureInput = 'Synthetic-Auth-' + userId;
  await prismaPlatform.user.create({ data: {
    userId, email, name: 'Synthetic Better Auth Test', password: await bcrypt.hash(fixtureInput, 4),
    role: 'admin', isActive: true, emailVerified: true, emailVerifiedAt: new Date(),
  } });
  try {
    const { tokens } = await AuthService.login({ input: { email, password: fixtureInput } });
    const session = await prismaPlatform.session.findUnique({ where: { token: tokens.accessToken } });
    expect(session?.userId).toBe(userId);
    expect(tokens.accessToken.split('.')).toHaveLength(1);

    // Cover the original ba-46 scenario without depending on how long the logins take.
    vi.useFakeTimers({ toFake: ['Date'] });
    const [first, second] = await Promise.all([
      AuthService.login({ input: { email, password: fixtureInput } }),
      AuthService.login({ input: { email, password: fixtureInput } }),
    ]).finally(() => vi.useRealTimers());
    expect(first.tokens.accessToken).not.toBe(second.tokens.accessToken);
    expect(first.tokens.refreshToken).not.toBe(second.tokens.refreshToken);
    const concurrent = await prismaPlatform.session.findMany({
      where: { userId, token: { in: [first.tokens.accessToken, second.tokens.accessToken] } },
    });
    expect(concurrent).toHaveLength(2);
    for (const persisted of concurrent) {
      expect(persisted.accessExpiresAt?.getTime()).toBeLessThan(persisted.refreshExpiresAt!.getTime());
    }
  } finally {
    await prismaPlatform.user.delete({ where: { userId } });
  }
});
