import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { assertDisposableDatabase, assertDisposableDatabaseIdentity } from '../../../../scripts/ci/disposable-database.mjs';
import { runCatalogSync } from '@/features/planes/catalog-apply';
import { createPrismaCatalogPort } from '../../../../scripts/sync-plan-features';
import type { PrismaClient } from '@/generated/prisma/client';

assertDisposableDatabase(process.env);
let prisma: PrismaClient;
let verified = false;
const ids: string[] = [];
const name = `CRM-test-${crypto.randomUUID()}`;
const catalog = { [name]: { 'crm-cdp': true, 'cliente-retencion': false } };
const initial = { 'crm-cdp': false, legacy: { enabled: true }, widget: null };

async function fixture() {
  const plan = await prisma.plan.create({
    data: { nombre: name, duracionDias: 30, features: initial },
  });
  ids.push(plan.planId);
  return plan.planId;
}

const read = async (planId: string) => (await prisma.plan.findUniqueOrThrow({
  where: { planId }, select: { features: true },
})).features;

describe('catálogo CRM en PostgreSQL desechable', () => {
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
      if (verified && ids.length) await prisma.plan.deleteMany({ where: { planId: { in: ids } } });
    } finally {
      await prisma?.$disconnect();
    }
  });

  it('dry-run no escribe; apply conserva JSON extra y es idempotente', async () => {
    const id = await fixture();
    const port = createPrismaCatalogPort(prisma, { planId: id });

    expect((await runCatalogSync(port, catalog)).applied).toBe(0);
    expect(await read(id)).toEqual(initial);

    expect((await runCatalogSync(port, catalog, true)).applied).toBe(1);
    const merged = { ...initial, ...catalog[name] };
    expect(await read(id)).toEqual(merged);
    expect(await runCatalogSync(port, catalog, true)).toEqual({ actions: [], applied: 0 });
    expect(await read(id)).toEqual(merged);
  });

  it('la comparación de JSON evita perder una modificación concurrente', async () => {
    const id = await fixture();
    const port = createPrismaCatalogPort(prisma, { planId: id });
    const concurrent = { ...initial, newSetting: 'preservar' };

    await expect(runCatalogSync({
      ...port,
      replace: async (row, features) => {
        await prisma.plan.update({ where: { planId: id }, data: { features: concurrent } });
        return port.replace(row, features);
      },
    }, catalog, true)).rejects.toThrow(/concurrente/i);

    expect(await read(id)).toEqual(concurrent);
  });
});
