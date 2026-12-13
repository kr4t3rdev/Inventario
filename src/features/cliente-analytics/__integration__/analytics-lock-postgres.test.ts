import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { prisma } from '@/lib/prisma';
import { withTestTenant } from '@/lib/db/tenant-context';
import { assertDisposableDatabase, assertDisposableDatabaseIdentity } from '../../../../scripts/ci/disposable-database.mjs';
import { ejecutarJobAnalyticsNocturno } from '../jobs/analytics-nightly-job';

assertDisposableDatabase(process.env);
const tenants = [crypto.randomUUID(), crypto.randomUUID()];
const previousMode = process.env.TENANT_ISOLATION_MODE;
let verified = false;
const ejecutar = (tenantId: string) => withTestTenant(tenantId, () => ejecutarJobAnalyticsNocturno({ tenantId }));

describe('exclusión de corridas analytics en PostgreSQL', () => {
  beforeAll(async () => {
    const identity = await prisma.$queryRaw<Array<{ databaseName: string; roleName: string; serverPort: number }>>`
      SELECT current_database() AS "databaseName", current_user AS "roleName", inet_server_port() AS "serverPort"`;
    assertDisposableDatabaseIdentity(identity[0], process.env);
    verified = true;
    process.env.TENANT_ISOLATION_MODE = 'enforce';
    for (const tenantId of tenants) await withTestTenant(tenantId, async () => {
      await prisma.tenant.create({ data: { tenantId, nombre: 'Analytics lock test' } });
    });
  });
  afterAll(async () => {
    try {
      if (verified) for (const tenantId of tenants) await withTestTenant(tenantId, async () => {
        await prisma.basketAnalysis.deleteMany({ where: { tenantId } });
        await prisma.cohorteAnalytics.deleteMany({ where: { tenantId } });
        await prisma.tenant.delete({ where: { tenantId } });
      });
    } finally {
      if (previousMode === undefined) delete process.env.TENANT_ISOLATION_MODE;
      else process.env.TENANT_ISOLATION_MODE = previousMode;
      await prisma.$disconnect();
    }
  });

  it('otra conexión excluye solo el mismo tenant y libera al finalizar', async () => {
    const [a, b] = tenants;
    let adquirido!: () => void;
    let liberar!: () => void;
    const listo = new Promise<void>(r => { adquirido = r; });
    const espera = new Promise<void>(r => { liberar = r; });
    const lock = withTestTenant(a, () => prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${JSON.stringify(['crm-analytics', a])}, 0))::text`;
      adquirido();
      await espera;
    }, { timeout: 15_000 }));
    try {
      await Promise.race([listo, lock]);
      expect(await ejecutar(a)).toMatchObject({ estado: 'ocupado', clientesActualizados: 0,
        etapas: { historial: 'omitida', rfm: 'omitida', basket: 'omitida', cohortes: 'omitida', churn: 'omitida' } });
      expect(await ejecutar(b)).toMatchObject({ estado: 'exito', errores: [] });
      const mismatch = await withTestTenant(a, () => ejecutarJobAnalyticsNocturno({ tenantId: b }));
      expect(mismatch).toMatchObject({ estado: 'fallo', errores: [expect.stringContaining('Tenant incompatible')] });
    } finally {
      liberar();
      await lock;
    }
    expect(await ejecutar(a)).toMatchObject({ estado: 'exito', errores: [] });
  });
});
