import { expect, it, vi } from 'vitest';

vi.mock('@/lib/db/platform-prisma', () => ({ prismaPlatform: {} }));

it('imports without runtime credentials but fails closed when auth is first used', async () => {
  vi.resetModules();
  vi.stubEnv('NODE_ENV', 'production');
  vi.stubEnv('JWT_SECRET', '');
  try {
    const { auth } = await import('./better-auth');
    expect(() => auth.api).toThrow('Missing required environment variable: JWT_SECRET');
  } finally {
    vi.unstubAllEnvs();
  }
});
