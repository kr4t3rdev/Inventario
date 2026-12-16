import { expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

const { scripts } = JSON.parse(readFileSync('package.json', 'utf8')) as {
  scripts: Record<string, string>;
};

it('uses the same Prisma preflight for installation and manual generation', () => {
  expect(scripts['prisma:generate']).toBe('node scripts/ci/prisma-preflight.mjs');
  expect(scripts.postinstall).toBe('pnpm run prisma:generate');
});

it.each([
  ['test', 'vitest'],
  ['test:run', 'vitest run'],
  ['test:staging', 'vitest run --config vitest.staging.config.mjs'],
  ['test:live', 'vitest run --config vitest.live.config.mjs'],
  ['test:integration', 'vitest run --config vitest.integration.config.mjs'],
  ['test:ci:contracts', 'vitest run --config vitest.ci-contract.config.mjs'],
])('runs the preflight explicitly before %s without a lifecycle hook', (script, test) => {
  expect(scripts[script]).toBe(`pnpm run prisma:generate && ${test}`);
  expect(scripts[`pre${script}`]).toBeUndefined();
});

it('copies the Prisma preflight before the builder install runs postinstall', () => {
  const builder = readFileSync('Dockerfile', 'utf8').split('# Runtime')[0];
  const beforeInstall = builder.split('RUN pnpm install')[0];
  expect(beforeInstall).toMatch(/^COPY scripts\/ci\/prisma-preflight\.mjs (?:\.\/)?scripts\/ci\//m);
});
