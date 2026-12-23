import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { assertDisposableDatabase, assertDisposableDatabaseIdentity } from '../../../../scripts/ci/disposable-database.mjs';
import type { PrismaClient } from '@/generated/prisma/client';

assertDisposableDatabase(process.env);
let prisma: PrismaClient;
let verified = false;
const tenantId = crypto.randomUUID();
const pvId = crypto.randomUUID();

describe('política de cupón por punto de venta', () => {
  beforeAll(async () => {
    const { createPrismaClient } = await import('@/lib/db/create-prisma-client');
    prisma = createPrismaClient();
    const identity = await prisma.$queryRaw<Array<{
      databaseName: string; roleName: string; serverPort: number;
    }>>`SELECT current_database() AS "databaseName", current_user AS "roleName",
              inet_server_port() AS "serverPort"`;
    assertDisposableDatabaseIdentity(identity[0], process.env);
    verified = true;
  });

  afterAll(async () => {
    try {
      if (verified) {
        await prisma.$executeRaw`DELETE FROM "PuntoDeVenta" WHERE "pvId" = ${pvId}`;
        await prisma.$executeRaw`DELETE FROM "tenants" WHERE "tenantId" = ${tenantId}`;
      }
    } finally {
      await prisma?.$disconnect();
    }
  });

  it('permite escrituras anteriores sin política y conserva el valor nulo por defecto', async () => {
    await prisma.$executeRaw`INSERT INTO "tenants" ("tenantId", "nombre", "updatedAt")
      VALUES (${tenantId}, 'CRM test', now())`;
    await prisma.$executeRaw`INSERT INTO "PuntoDeVenta" ("pvId", "tenantId", "nombre", "updatedAt")
      VALUES (${pvId}, ${tenantId}, 'Caja anterior', now())`;
    const readPolicy = () => prisma.$queryRaw<Array<{ cuponPolitica: string | null }>>`
      SELECT "cuponPolitica" FROM "PuntoDeVenta" WHERE "pvId" = ${pvId}`;

    expect(await readPolicy()).toEqual([{ cuponPolitica: null }]);
    await prisma.$executeRaw`UPDATE "PuntoDeVenta" SET "cuponPolitica" = 'ESTRICTA'
      WHERE "pvId" = ${pvId}`;
    await prisma.$executeRaw`UPDATE "PuntoDeVenta" SET "nombre" = 'Caja renovada'
      WHERE "pvId" = ${pvId}`;
    expect(await readPolicy()).toEqual([{ cuponPolitica: 'ESTRICTA' }]);
    expect(await prisma.$queryRaw`SELECT "nombre" FROM "PuntoDeVenta" WHERE "pvId" = ${pvId}`)
      .toEqual([{ nombre: 'Caja renovada' }]);
  });
});
