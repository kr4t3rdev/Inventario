import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { Client } from 'pg';
import {
  assertDisposableDatabase,
  assertDisposableDatabaseIdentity,
} from '../scripts/ci/disposable-database.cjs';
import type { E2EFixtureOwnership } from '../scripts/seed-e2e-user';

const syncPath = '/api/mobile/v1/products/sync';

test.use({ trace: 'off' });

test('sincroniza un cambio de producto después del catálogo inicial', async ({ request }) => {
  const databaseUrl = assertDisposableDatabase(process.env);
  const fixture: E2EFixtureOwnership = JSON.parse(
    await readFile('test-results/e2e-fixture-ownership.json', 'utf8'),
  );
  const password = process.env.E2E_USER_PASSWORD;
  if (!password || !fixture.tenantId.startsWith('e2e-')) {
    throw new Error('Se requieren las fixtures del globalSetup local.');
  }
  const tenantId = fixture.tenantId;
  const productId = fixture.fixtures.productoId;

  const anonymous = await request.get(`${syncPath}/snapshot`, { maxRedirects: 0 });
  expect(anonymous.status()).toBe(401);

  const login = await request.post('/api/mobile/v1/auth/login', {
    data: { email: fixture.email, password },
    headers: { 'x-tenant-id': tenantId },
    maxRedirects: 0,
  });
  expect(login.status()).toBe(200);
  const session = await login.json();
  expect(session.user.tenantId).toBe(tenantId);
  expect(typeof session.accessToken?.token).toBe('string');
  const headers = { Authorization: `Bearer ${session.accessToken.token}` };

  const snapshotResponse = await request.get(`${syncPath}/snapshot`, { headers, maxRedirects: 0 });
  expect(snapshotResponse.status()).toBe(200);
  const snapshot = await snapshotResponse.json();
  expect(snapshot.items).toEqual(expect.arrayContaining([expect.objectContaining({ id: productId })]));
  expect(typeof snapshot.changesCursor).toBe('string');
  const original = snapshot.items.find((item: { id: string }) => item.id === productId);
  const updated = { nombre: `${original.nombre} (sync E2E)`, precioVenta: original.precioVenta + 1 };

  const client = new Client({ connectionString: databaseUrl });
  try {
    await client.connect();
    const identity = await client.query<{
      databaseName: string; roleName: string; serverPort: number;
    }>(`SELECT current_database() AS "databaseName", current_user AS "roleName",
              current_setting('port')::int AS "serverPort"`);
    assertDisposableDatabaseIdentity(identity.rows[0], process.env);
    const result = await client.query(
      `UPDATE "Producto" SET "nombre" = $1, "precioVenta" = $2, "updatedAt" = CURRENT_TIMESTAMP
       WHERE "id" = $3 AND "tenantId" = $4`,
      [updated.nombre, updated.precioVenta, productId, tenantId],
    );
    expect(result.rowCount).toBe(1);
  } finally {
    await client.end();
  }

  const pull = async (cursor: string) => {
    const response = await request.get(`${syncPath}/changes`, {
      headers,
      params: { cursor },
      maxRedirects: 0,
    });
    expect(response.status()).toBe(200);
    return response.json();
  };

  const delta = await pull(snapshot.changesCursor);
  expect(delta.changes).toEqual([
    expect.objectContaining({
      productId,
      operation: 'UPSERT',
      product: expect.objectContaining({ id: productId, ...updated }),
    }),
  ]);
  expect(typeof delta.cursor).toBe('string');
  expect(delta.cursor).not.toBe(snapshot.changesCursor);
  expect(await pull(snapshot.changesCursor)).toEqual(delta);
  expect(await pull(delta.cursor)).toEqual({ changes: [], cursor: delta.cursor });

  for (const params of [{}, { cursor: delta.cursor, limit: 9999 }]) {
    const invalid = await request.get(`${syncPath}/changes`, { headers, params, maxRedirects: 0 });
    expect(invalid.status()).toBe(400);
  }
});
