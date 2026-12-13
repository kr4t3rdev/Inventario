import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@/generated/prisma';
import { assertDisposableDatabase, assertDisposableDatabaseIdentity } from '../../../../scripts/ci/disposable-database.mjs';

assertDisposableDatabase(process.env);
let db: PrismaClient;
beforeAll(async () => {
  const { PrismaClient } = await import('@/generated/prisma');
  db = new PrismaClient();
  const [identity] = await db.$queryRaw<Array<{ databaseName: string; roleName: string; serverPort: number }>>`
    SELECT current_database() AS "databaseName", current_user AS "roleName", inet_server_port() AS "serverPort"`;
  assertDisposableDatabaseIdentity(identity, process.env);
});
afterAll(async () => { await db?.$disconnect(); });

describe('marcador de compra CDP', () => {
  it('distingue ventas históricas sin marcador de ventas futuras pendientes', async () => {
    const column = await db.$queryRaw`SELECT is_nullable, column_default FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'Venta' AND column_name = 'cdpCompraProcesada'`;
    expect(column).toEqual([{ is_nullable: 'YES', column_default: 'false' }]);
  });
});
