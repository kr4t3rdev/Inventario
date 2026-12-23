import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { assertDisposableDatabase, assertDisposableDatabaseIdentity } from '../../../../scripts/ci/disposable-database.mjs';
import { prisma } from '@/lib/prisma';
import { withTestTenant } from '@/lib/db/tenant-context';
import { getCurrentUser } from '@/lib/server-actions/get-current-user';
import { authenticateUser } from '@/lib/auth-middleware';
import { GET } from '@/app/api/mobile/v1/accounting/reconciliation/sales/route';
import { GET as legacyGet } from '@/app/api/contabilidad/reconciliacion/ventas/route';
import { AccountingReconciliationService } from '../services/accounting-reconciliation-service';
import { getVentasPendientesAction } from '../actions-reconciliacion';
import { buildAppliedFxEvidence } from '../domain/fx-evidence';
import { NextRequest } from 'next/server';

assertDisposableDatabase(process.env);
vi.mock('@/lib/server-actions/get-current-user');
vi.mock('@/lib/auth-middleware', async original => ({ ...await original<typeof import('@/lib/auth-middleware')>(), authenticateUser: vi.fn() }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
const prefix = `r19-fx-${randomUUID()}`;
const ids: string[] = [];
let userId = '';
let safe = false;

async function fixture(suffix: string) {
  const tenantId = (await prisma.tenant.create({ data: { nombre: prefix + suffix, slug: prefix + suffix } })).tenantId;
  ids.push(tenantId);
  return withTestTenant(tenantId, async () => {
    const { pvId } = await prisma.puntoDeVenta.create({ data: { tenantId, nombre: prefix } });
    const { cuentaId } = await prisma.cuentaBancaria.create({ data: { tenantId, nombreBanco: prefix, numeroCuenta: prefix, tipoCuenta: 'CORRIENTE', moneda: 'USD' } });
    const { tipoId } = await prisma.tipoPago.create({ data: { tenantId, nombre: prefix, requiereCuenta: false } });
    const actor = { userId, name: prefix, email: prefix + '@test.local', role: 'admin' as const, isActive: true, tenantId, tenantRole: 'manager' as const, planFeatures: { contabilidad: true }, permissions: new Set(['financiero.contabilidad.acceder']) };
    const sale = (total: number, createdAt: Date) => prisma.venta.create({ data: { tenantId, puntoDeVentaId: pvId, cantidad: 1, total, estado: 'ENTREGADA', createdAt } });
    const pay = (ventaId: string, amount: number, rate?: number, valid = false) => prisma.reconciliacionVenta.create({ data: {
      tenantId, ventaId, cuentaId, tipoPagoId: tipoId, reconciliadoPor: userId, monto: amount, moneda: 'USD', tasaCambio: rate,
      ...(valid ? { montoConvertido: amount * rate!, ...buildAppliedFxEvidence({ originalAmount: amount, originalCurrency: 'USD', functionalCurrency: 'CUP', exchangeRate: rate, convertedAmount: amount * rate!, rateEffectiveAt: new Date('2026-01-01'), source: 'test' }) } : {}),
    } });
    return { tenantId, actor, sale, pay };
  });
}

beforeAll(async () => {
  const [identity] = await prisma.$queryRaw<Array<{ databaseName: string; roleName: string; serverPort: number }>>`
    SELECT current_database() AS "databaseName", current_user AS "roleName", inet_server_port() AS "serverPort"
  `;
  assertDisposableDatabaseIdentity(identity, process.env);
  safe = true;
  userId = (await prisma.user.create({ data: { name: prefix, email: prefix + '@test.local', password: 'synthetic-only' } })).userId;
});

afterAll(async () => {
  if (!safe) return;
  await prisma.reconciliacionVenta.deleteMany({ where: { tenantId: { in: ids } } });
  for (const tenantId of ids) {
    await prisma.venta.deleteMany({ where: { tenantId } });
    await prisma.tipoPago.deleteMany({ where: { tenantId } });
    await prisma.cuentaBancaria.deleteMany({ where: { tenantId } });
    await prisma.puntoDeVenta.deleteMany({ where: { tenantId } });
    await prisma.tenant.deleteMany({ where: { tenantId } });
  }
  await prisma.user.deleteMany({ where: { userId } });
});

describe('R19 #76 evidencia FX en pendientes', () => {
  it.each([undefined, 0, -1, 2])('falla cerrado con tasa %s sin evidencia verificable (web y móvil)', async (rate) => {
    const f = await fixture(String(rate));
    await withTestTenant(f.tenantId, async () => {
      const v = await f.sale(100, new Date('2026-01-01'));
      await f.pay(v.ventaId, 100, rate);
      vi.mocked(getCurrentUser).mockResolvedValue(f.actor);
      expect(await getVentasPendientesAction({})).toMatchObject({ success: false, error: { code: 'FX_EVIDENCE_MISSING' } });
      vi.mocked(authenticateUser).mockResolvedValue({ user: f.actor });
      const response = await GET(new NextRequest('http://localhost/api/mobile/v1/accounting/reconciliation/sales'));
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ code: 'FX_EVIDENCE_MISSING' });
    });
  });

  it('legacy también falla cerrado con pago nominal USD sin evidencia', async () => {
    const f = await fixture('legacy');
    await withTestTenant(f.tenantId, async () => {
      const v = await f.sale(100, new Date('2026-01-01'));
      await f.pay(v.ventaId, 100);
      vi.mocked(authenticateUser).mockResolvedValue({ user: f.actor });
      const result = await legacyGet(new NextRequest('http://localhost/api/contabilidad/reconciliacion/ventas'));
      expect(result.status).toBe(400);
      expect(await result.json()).toMatchObject({ code: 'FX_EVIDENCE_MISSING' });
    });
  });

  it('evidencia válida liquida correctamente, conserva total/paginación y aísla pagos extranjeros', async () => {
    const f = await fixture('valid');
    const foreign = await fixture('foreign');
    const a = await withTestTenant(f.tenantId, async () => {
      const v = await f.sale(100, new Date('2026-01-03'));
      await f.pay(v.ventaId, 20, 2, true);
      const b = await f.sale(100, new Date('2026-01-02'));
      await f.pay(b.ventaId, 50, 2, true);
      await f.sale(100, new Date('2026-01-01'));
      return v;
    });
    // Historical inconsistent foreign tenant reference must not make this sale disappear.
    await withTestTenant(foreign.tenantId, () => foreign.pay(a.ventaId, 200));
    await withTestTenant(f.tenantId, async () => {
      vi.mocked(getCurrentUser).mockResolvedValue(f.actor);
      const web = await getVentasPendientesAction({ limit: 1 });
      expect(web).toMatchObject({ success: true, data: { ventas: [{ ventaId: a.ventaId, totalPagado: 40, saldoPendiente: 60 }], pagination: { total: 2, totalPages: 2 } } });
      const mobile = await AccountingReconciliationService.listPendingSales({ tenantId: f.tenantId, limit: 1 });
      expect(mobile).toMatchObject({ ventas: [{ ventaId: a.ventaId, totalPagado: 40, saldoPendiente: 60 }], pagination: { total: 2, totalPages: 2 } });
      const next = await AccountingReconciliationService.listPendingSales({ tenantId: f.tenantId, page: 2, limit: 1 });
      expect(next).toMatchObject({ ventas: [{ totalPagado: 0, saldoPendiente: 100 }], pagination: { total: 2 } });
    });
  });
});
