import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Client } from 'pg';
import { expect, it } from 'vitest';
import {
  assertDisposableDatabase,
  assertDisposableDatabaseIdentity,
} from '../../../../scripts/ci/disposable-database.mjs';

// Relevant historical columns only: 45b08d0b (before Kardex decimal migration).
// This is not a migration of the full application or a replay of prisma migrate deploy.
const migrationPaths = [
  ['20261222204500_kardex_costos_decimales', '60b2a8482a3285f44b676829e906b3ae1c925041dd471903ee384129b6656d62'],
  ['20261222205700_documentos_inventario_costos_decimales', '52d3299047724f08e096c1e30c4ac7a23cf4636f37df1454fdce9e210919c1fd'],
] as const;
const tables = [
  ['StockMoveLine', 'id'],
  ['AjusteInventario', 'id'],
  ['Merma', 'mermaId'],
  ['Transferencia', 'transferenciaId'],
] as const;

async function snapshot(client: Client) {
  const rows = [];
  for (const [table, id] of tables) {
    const result = await client.query(`SELECT to_jsonb(t) AS row FROM "${table}" t ORDER BY "${id}"`);
    rows.push(result.rows.map((r) => r.row));
  }
  const constraints = await client.query(`
    SELECT conrelid::regclass::text AS table_name, conname,
      pg_get_constraintdef(oid) AS definition
    FROM pg_constraint WHERE connamespace = current_schema()::regnamespace
    ORDER BY table_name, conname
  `);
  return { rows, constraints: constraints.rows };
}

async function costColumns(client: Client) {
  const result = await client.query<{ dtype: string; not_null: boolean }>(`
    SELECT format_type(a.atttypid, a.atttypmod) AS dtype, a.attnotnull AS not_null
    FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
    WHERE c.relnamespace = current_schema()::regnamespace
      AND c.relname IN ('StockMoveLine', 'AjusteInventario', 'Merma', 'Transferencia')
      AND a.attname IN ('costoUnitario', 'costoTotal')
      AND NOT a.attisdropped
    ORDER BY c.relname, a.attname
  `);
  return result.rows;
}

it('preserves historical integers, identity, relationships and nulls when widening inventory costs', async () => {
  const connectionString = assertDisposableDatabase(process.env);
  const client = new Client({ connectionString, ssl: false });
  await client.connect();
  try {
    const identity = await client.query(`SELECT current_database() AS "databaseName",
      current_user AS "roleName", inet_server_port() AS "serverPort"`);
    assertDisposableDatabaseIdentity(identity.rows[0], process.env);
    const schema = 'm2_cost_' + randomUUID().replaceAll('-', '');
    await client.query('BEGIN');
    try {
      await client.query(`CREATE SCHEMA "${schema}"; SET LOCAL search_path TO "${schema}"`);
      expect((await client.query('SELECT current_schema() AS name')).rows[0].name).toBe(schema);
      // Synthetic relations model only the historical rows and columns touched here.
      await client.query(`
        CREATE TABLE tenants ("tenantId" TEXT PRIMARY KEY);
        CREATE TABLE "Producto" (id TEXT PRIMARY KEY, "tenantId" TEXT NOT NULL REFERENCES tenants);
        CREATE TABLE "StockMoveLine" (
          id TEXT PRIMARY KEY, "tenantId" TEXT NOT NULL REFERENCES tenants,
          "productoId" TEXT NOT NULL REFERENCES "Producto",
          "ubicacionId" TEXT NOT NULL, cantidad INT NOT NULL,
          "costoUnitario" INT NOT NULL, "costoTotal" INT NOT NULL
        );
        CREATE TABLE "AjusteInventario" (
          id TEXT PRIMARY KEY, "tenantId" TEXT NOT NULL REFERENCES tenants,
          "productoId" TEXT NOT NULL, "ubicacionId" TEXT NOT NULL,
          "cantidadTeorica" INT NOT NULL, "cantidadContada" INT NOT NULL, diferencia INT NOT NULL,
          "costoUnitario" INT NOT NULL, "costoTotal" INT NOT NULL
        );
        CREATE TABLE "Merma" (
          "mermaId" TEXT PRIMARY KEY, "tenantId" TEXT NOT NULL REFERENCES tenants,
          "productoId" TEXT NOT NULL REFERENCES "Producto", cantidad INT NOT NULL, "costoTotal" INT
        );
        CREATE TABLE "Transferencia" (
          "transferenciaId" TEXT PRIMARY KEY, "tenantId" TEXT NOT NULL REFERENCES tenants,
          "productoId" TEXT NOT NULL REFERENCES "Producto", cantidad INT NOT NULL,
          "origenId" TEXT, "destinoId" TEXT, "costoUnitario" INT, "costoTotal" INT
        );
        INSERT INTO tenants VALUES ('tenant-a'), ('tenant-b');
        INSERT INTO "Producto" VALUES ('product-a', 'tenant-a'), ('product-b', 'tenant-b');
        INSERT INTO "StockMoveLine" VALUES
          ('move-a', 'tenant-a', 'product-a', 'warehouse-a', 3, 25, 75),
          ('reverse-a', 'tenant-a', 'product-a', 'warehouse-a', -1, 25, -25),
          ('move-b', 'tenant-b', 'product-b', 'warehouse-b', 1, 2147483647, 2147483647);
        INSERT INTO "AjusteInventario" VALUES
          ('adjust-a', 'tenant-a', 'product-a', 'warehouse-a', 3, 2, -1, 25, 25),
          ('adjust-b', 'tenant-b', 'product-b', 'warehouse-b', 0, 1, 1, 0, 0);
        INSERT INTO "Merma" VALUES
          ('loss-a', 'tenant-a', 'product-a', 1, 25), ('loss-b', 'tenant-b', 'product-b', 1, NULL);
        INSERT INTO "Transferencia" VALUES
          ('transfer-a', 'tenant-a', 'product-a', 3, 'warehouse-a', 'counter-a', 25, 75),
          ('transfer-b', 'tenant-b', 'product-b', 1, 'warehouse-b', 'counter-b', NULL, NULL);
      `);
      const before = await snapshot(client);
      const typesBefore = await costColumns(client);
      expect(before.rows.map((rows) => rows.length)).toEqual([3, 2, 2, 2]);
      expect(typesBefore).toHaveLength(7);
      expect(typesBefore.map((c) => c.dtype)).toEqual(Array(7).fill('integer'));

      for (const [folder, sha] of migrationPaths) {
        const sql = readFileSync(resolve('prisma/migrations', folder, 'migration.sql'), 'utf8');
        expect(createHash('sha256').update(sql).digest('hex')).toBe(sha);
        await client.query(sql);
      }

      expect(await snapshot(client)).toEqual(before);
      expect(await costColumns(client)).toEqual(typesBefore.map((c) => ({ ...c, dtype: 'numeric(20,4)' })));
      expect((await client.query(`SELECT "costoTotal"::text AS amount FROM "StockMoveLine" WHERE id = 'move-b'`)).rows[0].amount)
        .toBe('2147483647.0000');
      expect((await client.query(`SELECT "costoTotal"::text AS amount FROM "StockMoveLine" WHERE id = 'reverse-a'`)).rows[0].amount)
        .toBe('-25.0000');

      // Widened columns must preserve a four-decimal synthetic value, not round it to integer.
      const changes = await client.query(`
        UPDATE "Transferencia" SET "costoUnitario" = 0.1234, "costoTotal" = 0.3702
          WHERE "transferenciaId" = 'transfer-a'
          RETURNING "costoUnitario"::text AS unit, "costoTotal"::text AS total
      `);
      expect(changes.rows).toEqual([{ unit: '0.1234', total: '0.3702' }]);
      const unaffected = await client.query(`SELECT "costoUnitario", "costoTotal" FROM "Transferencia"
        WHERE "transferenciaId" = 'transfer-b'`);
      expect(unaffected.rows).toEqual([{ costoUnitario: null, costoTotal: null }]);
    } finally {
      // Own schema and fixtures disappear atomically, including upon assertion failure.
      await client.query('ROLLBACK');
    }
  } finally {
    await client.end();
  }
});
