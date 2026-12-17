import { existsSync, readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const path = '.github/workflows/docker-preview-build.yml';
const sha = '8abf9fed8c5c0d107c73a94ce05438e2cbb84c30';

it('builds only the audited CRM SHA in a disposable CI runner', () => {
  expect(existsSync(path)).toBe(true);
  const workflow = readFileSync(path, 'utf8');
  expect(workflow).toContain("branches: ['feat/crm-train/preintegracion']");
  expect(workflow).toContain('runs-on: ubuntu-24.04');
  expect(workflow).toContain('contents: read');
  expect(workflow).toContain('persist-credentials: false');
  expect(workflow).toContain('ref: ' + sha);
  expect(workflow).toContain('test "$(git rev-parse HEAD)" = "' + sha + '"');
  expect(workflow).toContain('docker build --pull --no-cache');
  expect(workflow).toContain('postgresql://test:test@127.0.0.1:5114/tcp_test_ci');
  expect(workflow).toContain('Verify no database URL is baked into runtime');
  expect(workflow).not.toMatch(/pull_request_target|secrets\.|docker push|railway up|vercel deploy/);
});
