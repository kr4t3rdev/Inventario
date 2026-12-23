import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@/generated/prisma/client';
import { assertDisposableDatabase, assertDisposableDatabaseIdentity } from '../../../../scripts/ci/disposable-database.mjs';

assertDisposableDatabase(process.env);
let db: PrismaClient;
beforeAll(async () => {
  const { createPrismaClient } = await import('@/lib/db/create-prisma-client');
  db = createPrismaClient();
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
  it('persiste marcadores acumulativos de reversión con defaults sin tocar el marcador histórico', async () => {
    const columnas = await db.$queryRaw`SELECT column_name, is_nullable, column_default
      FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'Venta'
      AND column_name IN ('cdpImporteRevertido', 'cdpFrecuenciaRevertida') ORDER BY column_name`;
    expect(columnas).toEqual([
      { column_name: 'cdpFrecuenciaRevertida', is_nullable: 'NO', column_default: 'false' },
      { column_name: 'cdpImporteRevertido', is_nullable: 'NO', column_default: '0' },
    ]);
  });

});
