import { beforeAll, describe, expect, it, vi } from 'vitest';
import { prisma } from '@/lib/prisma';
import { getCurrentUser } from '@/lib/server-actions/get-current-user';
import type { AuthenticatedUser } from '@/lib/auth-middleware';
import { renewLicenciaAction, convertDemoToPaidPlanAction, cleanupExpiredDemoLicenciasAction } from '../actions';
import { assignAdminTenantLicense, renewAdminLicense, updateAdminTenantLicense } from '../server/admin-global-queries';
import { upsertMiEmpresa } from '@/features/mi-empresa/services/mi-empresa-service';
import { assertDisposableDatabase, assertDisposableDatabaseIdentity } from '../../../../scripts/ci/disposable-database.mjs';

assertDisposableDatabase(process.env);
vi.mock('@/lib/server-actions/get-current-user');
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/features/sales-agent/services/notification-service', async importOriginal => ({
  ...await importOriginal<typeof import('@/features/sales-agent/services/notification-service')>(),
  deliverSalesAgentEmails: vi.fn(),
}));
const prefix = 'r29-license-' + crypto.randomUUID();
const name = () => prefix + '-' + crypto.randomUUID();
const msDay = 86400000;
let actor: AuthenticatedUser;
let planId: string, planB: string, agentId: string;
const tenant = async () => {
  const t = await prisma.tenant.create({ data: { nombre: name(), slug: name() } });
  await prisma.tenantMembership.create({ data: { tenantId: t.tenantId, userId: actor.userId, tenantRole: 'manager' } });
  return t.tenantId;
};
const license = (tenantId: string, isDemo = false) => prisma.tenantLicense.create({ data: {
  tenantId, planId, activa: true, isDemo, expiracion: new Date(Date.now() + (isDemo ? -10 : 30) * msDay),
  listPriceUsd: 100, finalPriceUsd: 100, features: {}, featureOverrides: {},
} });
const current = (tenantLicenseId: string) => prisma.tenantLicense.findUniqueOrThrow({ where: { tenantLicenseId } });
const affiliate = async (tenantId: string) => prisma.affiliateReferral.create({ data: { referrerTenantId: await tenant(), referredTenantId: tenantId, referredPlanId: planId } });
const input = (tenantLicenseId: string, other = {}) => ({ tenantLicenseId, planId, ...other });
async function lockWaiters(expected: number) {
  await vi.waitFor(async () => {
    const [r] = await prisma.$queryRaw<Array<{ n: bigint }>>`
      SELECT count(*) AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'
      AND (query LIKE '%tenant_licenses%' OR query LIKE '%pg_advisory_xact_lock%')
    `;
    expect(Number(r.n)).toBeGreaterThanOrEqual(expected);
  }, { timeout: 4000, interval: 25 });
}
async function licenseRace<T>(id: string, actions: Array<() => Promise<T>>) {
  let operations: Array<Promise<T>> = [];
  await prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT "tenantLicenseId" FROM tenant_licenses WHERE "tenantLicenseId" = ${id} FOR UPDATE`;
    operations = actions.map(f => f());
    await lockWaiters(actions.length);
  }, { timeout: 15000 });
  return Promise.all(operations);
}

beforeAll(async () => {
  const [identity] = await prisma.$queryRaw<Array<{ databaseName: string; roleName: string; serverPort: number }>>`
    SELECT current_database() AS "databaseName", current_user AS "roleName", inet_server_port() AS "serverPort"
  `;
  assertDisposableDatabaseIdentity(identity, process.env);
  const admin = await prisma.user.create({ data: { name: prefix, email: name() + '@test.invalid', password: 'synthetic-only', role: 'admin', isActive: true } });
  actor = { userId: admin.userId, name: admin.name, email: admin.email, role: 'admin', isActive: true };
  vi.mocked(getCurrentUser).mockImplementation(async () => actor);
  planId = (await prisma.plan.create({ data: { nombre: name(), duracionDias: 30, precio: 100, referralDiscountUsd: 10 } })).planId;
  planB = (await prisma.plan.create({ data: { nombre: name(), duracionDias: 60, precio: 150, referralDiscountUsd: 20 } })).planId;
  const agent = await prisma.user.create({ data: { name: name(), email: name() + '@test.invalid', password: 'synthetic-only', role: 'salesAgent', isActive: true } });
  agentId = agent.userId;
  await prisma.salesAgentProfile.create({ data: { userId: agentId, status: 'active' } });
});

describe('R29 license and profile business consistency', () => {
  it('195 one confirmed renewal remains one period after replay', async () => {
    const l = await license(await tenant());
    const data = input(l.tenantLicenseId, { registerPayment: true, amountPaidUsd: 100, idempotencyKey: name() });
    expect((await renewLicenciaAction(data)).success).toBe(true);
    const before = await current(l.tenantLicenseId);
    expect((await renewLicenciaAction(data)).success).toBe(true);
    expect(await prisma.tenantLicensePayment.count({ where: { tenantLicenseId: l.tenantLicenseId } })).toBe(1);
    expect((await current(l.tenantLicenseId)).expiracion).toEqual(before.expiracion);
    expect(before.expiracion.getTime()).toBe(l.expiracion.getTime() + 30 * msDay);
  });
  it('196 rejected payment leaves license and commissions unchanged', async () => {
    const t = await tenant(), l = await license(t);
    await prisma.salesAgentReferral.create({ data: { salesAgentUserId: agentId, referredTenantId: t } });
    const result = await renewLicenciaAction(input(l.tenantLicenseId, { registerPayment: true, amountPaidUsd: 89, idempotencyKey: name() }));
    expect(result.success).toBe(false);
    expect(await prisma.tenantLicensePayment.count({ where: { tenantLicenseId: l.tenantLicenseId } })).toBe(0);
    expect(await prisma.salesAgentCommissionLedger.count({ where: { sourceTenantLicenseId: l.tenantLicenseId } })).toBe(0);
    expect((await current(l.tenantLicenseId)).expiracion).toEqual(l.expiracion);
  });
  it('196 valid referred renewal records a single payment and commission and replays original evidence', async () => {
    const t = await tenant(), l = await license(t);
    await prisma.salesAgentReferral.create({ data: { salesAgentUserId: agentId, referredTenantId: t } });
    const data = input(l.tenantLicenseId, { registerPayment: true, amountPaidUsd: 90, idempotencyKey: name() });
    expect((await renewLicenciaAction(data)).success).toBe(true);
    expect((await renewLicenciaAction(data)).success).toBe(true);
    expect(await prisma.tenantLicensePayment.count({ where: { tenantLicenseId: l.tenantLicenseId } })).toBe(1);
    expect(await prisma.salesAgentCommissionLedger.count({ where: { sourceTenantLicenseId: l.tenantLicenseId } })).toBe(1);
    expect((await current(l.tenantLicenseId)).expiracion.getTime()).toBe(l.expiracion.getTime() + 30 * msDay);
  });
  it('196 payment recording failure rolls back the full renewal', async () => {
    const t = await tenant(), l = await license(t);
    const inactive = await prisma.user.create({ data: { name: name(), email: name() + '@test.invalid', password: 'synthetic-only', role: 'salesAgent', isActive: false } });
    await prisma.salesAgentProfile.create({ data: { userId: inactive.userId, status: 'active' } });
    await prisma.salesAgentReferral.create({ data: { salesAgentUserId: inactive.userId, referredTenantId: t } });
    const result = await renewLicenciaAction(input(l.tenantLicenseId, { registerPayment: true, amountPaidUsd: 90, idempotencyKey: name() }));
    expect(result.success).toBe(false);
    expect(await prisma.tenantLicensePayment.count({ where: { tenantLicenseId: l.tenantLicenseId } })).toBe(0);
    expect((await current(l.tenantLicenseId)).expiracion).toEqual(l.expiracion);
  });
  it.each(['web','mobile','assign','change'] as const)('197 %s preserves referred pricing', async path => {
    const t = await tenant(), l = await license(t);
    await affiliate(t);
    if (path === 'web') expect((await renewLicenciaAction(input(l.tenantLicenseId))).success).toBe(true);
    if (path === 'mobile') await renewAdminLicense(input(l.tenantLicenseId), actor);
    if (path === 'assign') await assignAdminTenantLicense({ tenantId: t, planId }, actor);
    if (path === 'change') await updateAdminTenantLicense({ tenantLicenseId: l.tenantLicenseId, planId: planB }, actor);
    const actual = path === 'assign' ? await prisma.tenantLicense.findFirstOrThrow({ where: { tenantId: t, activa: true } }) : await current(l.tenantLicenseId);
    expect(Number(actual.finalPriceUsd)).toBe(path === 'change' ? 130 : 90);
  });
  it('198 both distinct concurrent renewals preserve purchased periods', async () => {
    const l = await license(await tenant()), id = l.tenantLicenseId;
    const results = await licenseRace(id, [() => renewLicenciaAction(input(id)), () => renewLicenciaAction(input(id))]);
    expect(results.every(r => r.success)).toBe(true);
    expect((await current(id)).expiracion.getTime()).toBe(l.expiracion.getTime() + 60 * msDay);
  });
  it('199 simultaneous new assignments yield one active license', async () => {
    const t = await tenant();
    let ops: Array<Promise<Record<string, unknown>>> = [];
    await prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT "tenantId" FROM tenants WHERE "tenantId" = ${t} FOR UPDATE`;
      ops = [assignAdminTenantLicense({ tenantId: t, planId }, actor), assignAdminTenantLicense({ tenantId: t, planId }, actor)];
      await lockWaiters(2);
    }, { timeout: 15000 });
    await Promise.all(ops);
    expect(await prisma.tenantLicense.count({ where: { tenantId: t, activa: true } })).toBe(1);
  });
  it('200 profile write failure rolls back EAN catalog change', async () => {
    const t = await tenant();
    await prisma.miEmpresa.create({ data: { id: Math.floor(1000000000 + Math.random() * 1000000000), tenantId: t, usaCodigoEan13: false } });
    const category = await prisma.categoria.create({ data: { tenantId: t, nombre: name() } });
    const warehouse = await prisma.almacen.create({ data: { tenantId: t, nombre: name() } });
    const product = await prisma.producto.create({ data: { tenantId: t, nombre: name(), categoriaId: category.catId, almacenId: warehouse.almacenId, precioCosto: 1, precioVenta: 2, stock: 0 } });
    await expect(upsertMiEmpresa({ input: { usaCodigoEan13: true, confirmReset: true, cuentaBancariaId: name() }, user: { ...actor, tenantId: t } })).rejects.toThrow();
    expect(await prisma.producto.count({ where: { id: product.id } })).toBe(1);
    expect(await prisma.categoria.count({ where: { catId: category.catId } })).toBe(1);
    expect((await prisma.miEmpresa.findUniqueOrThrow({ where: { tenantId: t } })).usaCodigoEan13).toBe(false);
  });
  it('201 two concurrent conversions cannot both report success', async () => {
    const l = await license(await tenant(), true), id = l.tenantLicenseId;
    const results = await licenseRace(id, [() => convertDemoToPaidPlanAction(input(id)), () => convertDemoToPaidPlanAction({ tenantLicenseId: id, planId: planB })]);
    expect(results.filter(r => r.success)).toHaveLength(1);
    expect((await current(id)).isDemo).toBe(false);
  });
  it('202 stale cleanup preserves the newly converted paid license', async () => {
    const l = await license(await tenant(), true), id = l.tenantLicenseId;
    let cleanup!: ReturnType<typeof cleanupExpiredDemoLicenciasAction>;
    await prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT "tenantLicenseId" FROM tenant_licenses WHERE "tenantLicenseId" = ${id} FOR UPDATE`;
      cleanup = cleanupExpiredDemoLicenciasAction({ dryRun: false });
      await lockWaiters(1);
      await tx.tenantLicense.update({ where: { tenantLicenseId: id }, data: { isDemo: false, activa: true, expiracion: new Date(Date.now() + 30 * msDay) } });
    }, { timeout: 15000 });
    expect((await cleanup).success).toBe(true);
    expect((await current(id)).activa).toBe(true);
  });
});
