import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { prisma } from '@/lib/prisma';
import type { AuthenticatedUser } from '@/lib/auth-middleware';
import type { ProvisionAccountingPolicyInput } from '@/features/contabilidad/types/accounting-policy';
import { seedPlanContable, seedPlantillasGlobales } from '@/features/contabilidad-formal/services/seed-plan-contable';
import { emitirVentaCredito } from '@/features/contabilidad-formal/services/sale-posting-service';
import { setInitialAccountingPolicyAction } from '@/features/contabilidad/actions-accounting-policy';

const ctx = vi.hoisted(() => ({ user: null as AuthenticatedUser | null,
  beforeProvision: undefined as undefined | ((input: ProvisionAccountingPolicyInput) => Promise<void>),
}));
vi.mock('@/lib/server-actions/get-current-user', () => ({ getCurrentUser: vi.fn(async () => ctx.user) }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/auth/accounting-policy-capabilities', () => ({ canManageAccountingPolicy: vi.fn(async () => true) }));
vi.mock('@/features/contabilidad/services/tenant-accounting-policy-service', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/features/contabilidad/services/tenant-accounting-policy-service')>();
  return { ...real, provisionTenantAccountingPolicy: async (input: ProvisionAccountingPolicyInput) => {
    await ctx.beforeProvision?.(input);
    return real.provisionTenantAccountingPolicy(input);
  } };
});

const tenants: string[] = [];
const users: string[] = [];
const currencies = ['XQA', 'XQB'];
let previousMode: string | undefined;
async function fixture(canChange: boolean) {
  const unique = randomUUID();
  const tenant = await prisma.tenant.create({ data: { nombre: 'R26 policy', slug: unique } });
  tenants.push(tenant.tenantId);
  const user = await prisma.user.create({ data: { name: 'R26 QA', email: unique + '@r26.test', password: 'test-hash' } });
  users.push(user.userId);
  ctx.user = { userId: user.userId, tenantId: tenant.tenantId, role: 'user', tenantRole: 'manager',
    isActive: true, planFeatures: { 'moneda-principal-cambio': canChange, 'contabilidad-formal': true },
  } as AuthenticatedUser;
  await prisma.tenantLicense.create({ data: { tenantId: tenant.tenantId, activa: true,
    expiracion: new Date(Date.now() + 86400000), features: { 'contabilidad-formal': true },
  } });
  return { tenantId: tenant.tenantId, userId: user.userId };
}
const init = (functionalCurrencyCode: string) => setInitialAccountingPolicyAction({
  functionalCurrencyCode, reason: 'R26 prueba de moneda contable',
});

describe('R26 política contable PostgreSQL', () => {
  beforeAll(async () => {
    previousMode = process.env.CONTABILIDAD_FORMAL_MODE;
    process.env.CONTABILIDAD_FORMAL_MODE = 'enforce';
    await prisma.moneda.createMany({ data: currencies.map(codigo => ({ codigo, nombre: codigo, simbolo: codigo })) });
  });
  afterAll(async () => {
    ctx.beforeProvision = undefined;
    for (const tenantId of tenants) {
      await prisma.asiento.deleteMany({ where: { tenantId } });
      await prisma.cuentaRolTenant.deleteMany({ where: { tenantId } });
      await prisma.cuentaContable.deleteMany({ where: { tenantId } });
      await prisma.diario.deleteMany({ where: { tenantId } });
      await prisma.periodoContable.deleteMany({ where: { tenantId } });
      await prisma.tenantAccountingPolicy.deleteMany({ where: { tenantId } });
      await prisma.tenantLicense.deleteMany({ where: { tenantId } });
      await prisma.auditLog.deleteMany({ where: { entidadId: tenantId } });
      await prisma.tenant.delete({ where: { tenantId } });
    }
    await prisma.user.deleteMany({ where: { userId: { in: users } } });
    await prisma.moneda.deleteMany({ where: { codigo: { in: currencies } } });
    if (previousMode === undefined) delete process.env.CONTABILIDAD_FORMAL_MODE;
    else process.env.CONTABILIDAD_FORMAL_MODE = previousMode;
  });
  it('R26 #144 dos inicializaciones reales sin feature no sustituyen moneda', async () => {
    const f = await fixture(false);
    let reached!: () => void;
    let release!: () => void;
    const reachedGate = new Promise<void>(resolve => { reached = resolve; });
    const wait = new Promise<void>(resolve => { release = resolve; });
    ctx.beforeProvision = async input => {
      if (input.functionalCurrencyCode === 'XQB') { reached(); await wait; }
    };
    const second = init('XQB');
    try {
      await reachedGate;
      expect(await init('XQA')).toMatchObject({ success: true });
    } finally { release(); }
    const secondResult = await second;
    ctx.beforeProvision = undefined;
    expect(secondResult).toMatchObject({ success: false, error: { code: 'FEATURE_NOT_AVAILABLE' } });
    expect(await prisma.tenantAccountingPolicy.findUniqueOrThrow({ where: { tenantId: f.tenantId } }))
      .toMatchObject({ functionalCurrencyCode: 'XQA' });
  });
  it('R26 #145 devengo formal de venta crédito congela moneda sin cobro ni cierre', async () => {
    const f = await fixture(true);
    expect(await init('XQA')).toMatchObject({ success: true });
    await prisma.$transaction(async tx => { await seedPlantillasGlobales(tx); await seedPlanContable(tx, f.tenantId); });
    const when = new Date('2026-06-15T12:00:00Z');
    await prisma.periodoContable.create({ data: { tenantId: f.tenantId, codigo: 'R26', tipo: 'MENSUAL', estado: 'ABIERTO',
      fechaInicio: new Date('2026-06-01T00:00:00Z'), fechaFin: new Date('2026-06-30T23:59:59Z') } });
    const posted = await prisma.$transaction(tx => emitirVentaCredito(tx, f, {
      facturaId: randomUUID(), fecha: when, monto: 100, moneda: 'XQA',
    }));
    expect(posted.estado).toBe('CONTABILIZADO');
    expect(await prisma.asiento.count({ where: { tenantId: f.tenantId } })).toBe(1);
    expect(await prisma.reconciliacionVenta.count({ where: { tenantId: f.tenantId } })).toBe(0);
    expect(await init('XQB')).toMatchObject({ success: false, error: { code: 'FUNCTIONAL_CURRENCY_IMMUTABLE' } });
    expect(await prisma.tenantAccountingPolicy.findUniqueOrThrow({ where: { tenantId: f.tenantId } }))
      .toMatchObject({ functionalCurrencyCode: 'XQA' });
  });
});
