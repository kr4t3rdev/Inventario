import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { assertDisposableDatabase } from '../scripts/ci/disposable-database.cjs';
import type { E2EFixtureOwnership } from '../scripts/seed-e2e-user';

test.use({ trace: 'off' });

test('RESTOCK v1 requiere sesión, aísla tenant y devuelve errores de compensación', async ({ request }) => {
  assertDisposableDatabase(process.env);
  const fixture: E2EFixtureOwnership = JSON.parse(await readFile('test-results/e2e-fixture-ownership.json', 'utf8'));
  const password = process.env.E2E_USER_PASSWORD;
  if (!password || !fixture.tenantId.startsWith('e2e-')) throw new Error('Se requieren fixtures locales');
  const path = '/api/mobile/v1/compras/restock';
  expect((await request.get(path, { maxRedirects: 0 })).status()).toBe(401);
  const login = await request.post('/api/mobile/v1/auth/login', {
    data: { email: fixture.email, password }, headers: { 'x-tenant-id': fixture.tenantId }, maxRedirects: 0,
  });
  expect(login.status()).toBe(200);
  const session = await login.json();
  expect(session.user.tenantId).toBe(fixture.tenantId);
  const headers = { Authorization: `Bearer ${session.accessToken.token}` };
  const list = await request.get(path, { headers, params: { productoId: fixture.fixtures.productoId, limit: 10 } });
  expect(list.status()).toBe(200);
  expect(await list.json()).toMatchObject({ items: [], pagination: { page: 1, total: 0 } });
  const id = randomUUID();
  expect((await request.post(`${path}/${id}/cancel`, { headers, data: {} })).status()).toBe(400);
  expect((await request.post(`${path}/${id}/cancel`, { headers, data: { motivo: 'E2E inexistente' } })).status()).toBe(404);
});
