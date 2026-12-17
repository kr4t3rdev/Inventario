import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { prisma } from '@/lib/prisma';
import { withTestTenant } from '@/lib/db/tenant-context';
import { getCurrentUser } from '@/lib/server-actions/get-current-user';
import { assertDisposableDatabase, assertDisposableDatabaseIdentity } from '../../../../scripts/ci/disposable-database.mjs';
import { ejecutarJobAnalyticsAction } from '../actions';
import { ejecutarJobAnalyticsNocturno } from '../jobs/analytics-nightly-job';

vi.mock('@/lib/server-actions/get-current-user');
assertDisposableDatabase(process.env);
const tenants = Array.from({ length: 3 }, () => crypto.randomUUID());
const entidad = 'CRM_ANALYTICS_MANUAL';
const scope = (tenantId: string) => ({ entidad, entidadId: tenantId });
let verified = false;

function autenticar(tenantId: string, userId: string) {
  vi.mocked(getCurrentUser).mockResolvedValue({
    userId, tenantId, role: 'employee', tenantRole: 'custom', isActive: true,
    permissions: new Set(['operaciones.analitica.ejecutar']), planFeatures: { 'cliente-analytics': true },
  } as never);
}

describe('ejecución manual de analítica en PostgreSQL', () => {
  beforeAll(async () => {
    const identity = await prisma.$queryRaw<Array<{ databaseName: string; roleName: string; serverPort: number }>>`
      SELECT current_database() AS "databaseName", current_user AS "roleName", inet_server_port() AS "serverPort"`;
    assertDisposableDatabaseIdentity(identity[0], process.env);
    verified = true;
    for (const tenantId of tenants) await withTestTenant(tenantId, () =>
      prisma.tenant.create({ data: { tenantId, nombre: 'Analytics manual test' } }));
  });

  afterAll(async () => {
    if (verified) for (const tenantId of tenants) await withTestTenant(tenantId, async () => {
      await prisma.auditLog.deleteMany({ where: scope(tenantId) });
      await prisma.tenant.deleteMany({ where: { tenantId } });
    });
    await prisma.$disconnect();
  });

  it('registra actor y resultado, limita a otros actores de la misma empresa y permite otro tenant', async () => {
    const [a, b] = tenants;
    autenticar(a, 'actor-a');
    expect(await ejecutarJobAnalyticsAction()).toMatchObject({ success: true, data: { estado: 'exito' } });
    autenticar(a, 'otro-actor-a');
    expect(await ejecutarJobAnalyticsAction()).toMatchObject({ success: false, error: { code: 'ANALYTICS_COOLDOWN' } });
    const logs = await prisma.auditLog.findMany({ where: scope(a) });
    expect(logs).toMatchObject([{ usuarioId: 'actor-a', detalles: { tenantId: a, estado: 'exito' } }]);

    autenticar(b, 'actor-b');
    expect(await ejecutarJobAnalyticsAction()).toMatchObject({ success: true, data: { estado: 'exito' } });
    expect(await prisma.auditLog.count({ where: scope(b) })).toBe(1);
    expect(await withTestTenant(a, () => ejecutarJobAnalyticsNocturno({ tenantId: a }))).toMatchObject({ estado: 'exito' });

    await prisma.auditLog.update({ where: { id: logs[0].id }, data: { createdAt: new Date(Date.now() - 301_000) } });
    autenticar(a, 'otro-actor-a');
    expect(await ejecutarJobAnalyticsAction()).toMatchObject({ success: true, data: { estado: 'exito' } });
    expect(await prisma.auditLog.count({ where: scope(a) })).toBe(2);
  });

  it('solo admite una solicitud simultánea para la misma empresa', async () => {
    const c = tenants[2];
    autenticar(c, 'actor-c');
    const results = await Promise.all([ejecutarJobAnalyticsAction(), ejecutarJobAnalyticsAction()]);
    expect(results.filter(r => r.success)).toHaveLength(1);
    expect(results.find(r => !r.success)).toMatchObject({
      error: { code: expect.stringMatching(/^ANALYTICS_(COOLDOWN|BUSY)$/) },
    });
    expect(await prisma.auditLog.count({ where: scope(c) })).toBe(1);
  });
});
