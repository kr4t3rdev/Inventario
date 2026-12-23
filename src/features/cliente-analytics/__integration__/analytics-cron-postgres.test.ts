import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { GET } from '@/app/api/cron/fidelizacion-analytics/route';
import { prisma } from '@/lib/prisma';
import { withTestTenant } from '@/lib/db/tenant-context';
import { assertDisposableDatabase, assertDisposableDatabaseIdentity } from '../../../../scripts/ci/disposable-database.mjs';

assertDisposableDatabase(process.env);
const tenants = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
const previousMode = process.env.TENANT_ISOLATION_MODE;
let verified = false;
const url = 'http://localhost/api/cron/fidelizacion-analytics';
const request = () => new NextRequest(url, { headers: { authorization: 'Bearer synthetic-cron-secret' } });

describe('cron analytics con licencias reales sintéticas (sin scheduler)', () => {
  beforeAll(async () => {
    const identity = await prisma.$queryRaw<Array<{ databaseName: string; roleName: string; serverPort: number }>>`
      SELECT current_database() AS "databaseName", current_user AS "roleName", inet_server_port() AS "serverPort"`;
    assertDisposableDatabaseIdentity(identity[0], process.env);
    verified = true;
    process.env.TENANT_ISOLATION_MODE = 'enforce';
    vi.stubEnv('CRON_SECRET', 'synthetic-cron-secret');
    vi.stubEnv('CRM_ANALYTICS_CRON_ENABLED', '');
    const [activa, denegada, vencida] = tenants;
    for (const tenantId of tenants) await withTestTenant(tenantId, async () => {
      const ahora = Date.now();
      await prisma.tenant.create({ data: { tenantId, nombre: 'Cron analytics test' } });
      const pv = await prisma.puntoDeVenta.create({ data: { tenantId, nombre: 'Caja test' } });
      const cliente = await prisma.cliente.create({ data: { tenantId, nombre: 'Cliente test' } });
      await prisma.venta.create({ data: { tenantId, puntoDeVentaId: pv.pvId, clienteId: cliente.clienteId, cantidad: 1, total: 10000 } });
      await prisma.tenantLicense.create({ data: {
        tenantId, activa: true, inicio: new Date(ahora - 2 * 86_400_000),
        expiracion: new Date(ahora + (tenantId === vencida ? -1 : 2) * 86_400_000),
        features: { 'cliente-analytics': true },
      } });
      if (tenantId === activa || tenantId === denegada) await prisma.tenantLicense.create({ data: {
        tenantId, activa: true, inicio: new Date(ahora - 86_400_000), expiracion: new Date(ahora + 2 * 86_400_000),
        features: { 'cliente-analytics': true }, featureOverrides: { 'cliente-analytics': tenantId === activa },
      } });
    });
  });
  afterAll(async () => {
    try {
      if (verified) for (const tenantId of tenants) await withTestTenant(tenantId, async () => {
        await prisma.analyticsCronEjecucion.deleteMany({ where: { tenantId } });
        await prisma.analyticsCronCursor.deleteMany({ where: { tenantId } });
        await prisma.basketAnalysis.deleteMany({ where: { tenantId } });
        await prisma.cohorteAnalytics.deleteMany({ where: { tenantId } });
        await prisma.clienteAnalytics.deleteMany({ where: { tenantId } });
        await prisma.venta.deleteMany({ where: { tenantId } });
        await prisma.cliente.deleteMany({ where: { tenantId } });
        await prisma.puntoDeVenta.deleteMany({ where: { tenantId } });
        await prisma.tenantLicense.deleteMany({ where: { tenantId } });
        await prisma.tenant.delete({ where: { tenantId } });
      });
    } finally {
      vi.unstubAllEnvs();
      if (previousMode === undefined) delete process.env.TENANT_ISOLATION_MODE;
      else process.env.TENANT_ISOLATION_MODE = previousMode;
      await prisma.$disconnect();
    }
  });

  it('deshabilitado no escribe; en aislamiento procesa solo licencia vigente y efectiva, una vez', async () => {
    const contar = (tenantId: string) => withTestTenant(tenantId, async () => await prisma.clienteAnalytics.count({ where: { tenantId } }));
    expect((await GET(request())).status).toBe(503);
    expect(await Promise.all(tenants.map(contar))).toEqual([0, 0, 0]);
    // Exclusivamente dentro del proceso de prueba contra el clúster desechable.
    vi.stubEnv('CRM_ANALYTICS_CRON_ENABLED', 'true');
    const jornada = new Date(Date.now() + 86_400_000); jornada.setUTCHours(8, 0, 0, 0);
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(jornada);
    try {
    const r = await GET(request());
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ tenantIds: [tenants[0]], clientesActualizados: 1,
      cohortesActualizadas: 1, churnClientesActualizados: 1,
      resultados: [{ tenantId: tenants[0], estado: 'exito', errores: [] }] });
    expect(await Promise.all(tenants.map(contar))).toEqual([1, 0, 0]);
    const repetido = await GET(request());
    expect(repetido.status).toBe(200);
    expect(await repetido.json()).toMatchObject({ admitidos: 0, noAdmitidos: 0, resultados: [], alertasPendientes: 0 });
    expect(await withTestTenant(tenants[0], async () => await prisma.analyticsCronEjecucion.count({ where: { tenantId: tenants[0] } }))).toBe(1);
    expect(await withTestTenant(tenants[0], async () => await prisma.analyticsCronCursor.findUniqueOrThrow({ where: { tenantId: tenants[0] } }))).toMatchObject({
      estado: 'COMPLETO', intentos: 1, alertaPendiente: false,
    });
    vi.setSystemTime(new Date(jornada.getTime()+2*3600000));
    const fuera = await GET(request());
    expect(fuera.status).toBe(200);
    expect(await fuera.json()).toMatchObject({ estado: 'FUERA_VENTANA', resultados: [] });
    } finally { vi.useRealTimers(); }
  });
});
