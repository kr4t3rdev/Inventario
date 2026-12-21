// @vitest-environment node
import { expect, it, vi } from 'vitest';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';

it('conserva el manifiesto fuera de test-results sin ejecutar limpieza', async () => {
  const root = await mkdtemp(join(tmpdir(), 'playwright-retain-'));
  const id = 'e2e-12345678-1234-4234-8234-123456789012';
  const data = JSON.stringify({ tenantId: id });
  try {
    await mkdir(join(root, 'test-results'));
    await writeFile(join(root, 'test-results/e2e-fixture-ownership.json'), data);
    vi.stubEnv('E2E_RETAIN_FIXTURES', '1');
    vi.stubEnv('ALLOW_DISPOSABLE_TEST_DB', '');
    const teardown = createRequire(import.meta.url)('../../../e2e/global-teardown.cjs');
    await teardown({ rootDir: join(root, 'e2e') });
    expect(await readFile(join(root, 'e2e/artifacts', `${id}.json`), 'utf8')).toBe(data);
  } finally {
    vi.unstubAllEnvs();
    await rm(root, { recursive: true });
  }
});
