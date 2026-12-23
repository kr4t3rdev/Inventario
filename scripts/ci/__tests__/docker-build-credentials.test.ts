import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const dockerfile = readFileSync('Dockerfile', 'utf8');
const runtime = dockerfile.slice(dockerfile.indexOf('FROM node:22-slim'));
const db = 'postgresql://test:test@127.0.0.1:5114/tcp_test_ci';

it('uses only a dummy loopback DB in the builder and leaves runtime credentials unset', () => {
  expect(dockerfile).not.toMatch(/^ARG\s+(DATABASE_URL|DIRECT_URL|JWT_SECRET|REFRESH_JWT_SECRET)\b/m);
  expect(dockerfile).toContain(`RUN DATABASE_URL=${db} pnpm run prisma:generate`);
  expect(dockerfile).toContain(`RUN DATABASE_URL=${db} \\`);
  expect(runtime).not.toMatch(/\b(DATABASE_URL|DIRECT_URL|JWT_SECRET|REFRESH_JWT_SECRET)=/);
});

it('provides independent, ephemeral auth values only to the Next build command', () => {
  const build = dockerfile.split('RUN DATABASE_URL=').at(-1)?.split('# Runtime')[0];
  expect(build).toContain('JWT_SECRET="$(openssl rand -hex 32)"');
  expect(build).toContain('REFRESH_JWT_SECRET="$(openssl rand -hex 32)"');
  expect(build).toContain('pnpm build');
  expect(dockerfile).not.toMatch(/^ENV\s+(JWT_SECRET|REFRESH_JWT_SECRET)\b/m);
});

it('excludes root and nested dotenv files from the Docker context', () => {
  const ignore = readFileSync('.dockerignore', 'utf8').split(/\r?\n/);
  expect(ignore).toContain('**/.env');
  expect(ignore).toContain('**/.env.*');
});
