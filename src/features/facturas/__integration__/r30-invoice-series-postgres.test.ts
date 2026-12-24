import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { AuthenticatedUser } from '@/lib/auth-middleware';
import { assertDisposableDatabase, assertDisposableDatabaseIdentity } from '../../../../scripts/ci/disposable-database.mjs';
import { prisma } from '@/lib/prisma';
import { withTestTenant } from '@/lib/db/tenant-context';
import { updateFacturaAction } from '../actions';
import { createSerieFacturacionAction } from '@/features/series-facturacion/actions';
import { VentaLifecycleService } from '@/features/ventas/services/venta-lifecycle-service';
import { AccountingReconciliationService } from '@/features/contabilidad/services/accounting-reconciliation-service';
import { resolverSerieYNumero } from '@/features/ventas/services/serie-facturacion-service';

assertDisposableDatabase(process.env);
const ctx = vi.hoisted(() => ({ actor: null as AuthenticatedUser | null, failPrefix: null as string | null }));
vi.mock('@/lib/server-actions/get-current-user', () => ({ getCurrentUser: async () => ctx.actor }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/features/turnos-pos', () => ({ getOrCreateTurnoActivo: vi.fn() }));
// The real DB performs all writes. Only the second operation of a requested
// replacement can fail on demand, including inside the actual transaction.
vi.mock('@/lib/prisma', async (load) => {
  const real = await load<typeof import('@/lib/prisma')>();
  function wrap<T extends object>(db: T): T {
    return new Proxy(db, {
      get(target, key, receiver) {
        const value = Reflect.get(target, key, receiver);
        if (key === '$transaction') return (fn: unknown, options?: unknown) =>
          value.call(target, typeof fn === 'function' ? (tx: object) => fn(wrap(tx)) : fn, options);
        if (key !== 'serieFacturacion') return value;
        return new Proxy(value, {
          get(delegate, op, modelReceiver) {
            if (op !== 'create') return Reflect.get(delegate, op, modelReceiver);
            return (args: { data: { prefijo: string } }) => {
              if (ctx.failPrefix && args.data.prefijo === ctx.failPrefix) throw new Error('synthetic series create failure');
              return delegate.create(args);
            };
          },
        });
      },
    });
  }
  const db = wrap(real.prisma);
  return { ...real, prisma: db, default: db };
});

beforeAll(async () => {
  const [identity] = await prisma.$queryRaw<Array<{ databaseName: string; roleName: string; serverPort: number }>>`SELECT current_database() AS "databaseName", current_user AS "roleName", inet_server_port() AS "serverPort"`;
  assertDisposableDatabaseIdentity(identity, process.env);
});
async function fixture() {
  const suffix = 'r30-invoice-' + randomUUID();
  const tenantId = (await prisma.tenant.create({ data: { nombre: suffix, slug: suffix } })).tenantId;
  const userId = (await prisma.user.create({ data: { name: suffix, email: suffix + '@test.invalid', password: 'synthetic' } })).userId;
  const actor: AuthenticatedUser = {
    tenantId, userId, name: suffix, email: suffix + '@test.invalid', role: 'regularUser', isActive: true,
    tenantRole: 'manager', permissions: new Set(['ventas.pedido.gestionar', 'financiero.conciliaciones.gestionar']), planFeatures: { 'ventas-pedidos': true, facturacion: true, 'ventas-factura': true, 'cuentas-cobrar': true, contabilidad: true, 'series-facturacion': true },
  };
  ctx.actor = actor;
  const inTenant = <T>(fn: () => Promise<T>) => withTestTenant(tenantId, fn);
  return inTenant(async () => {
    const clienteId = (await prisma.cliente.create({ data: { tenantId, nombre: suffix } })).clienteId;
    const pvId = (await prisma.puntoDeVenta.create({ data: { tenantId, nombre: suffix, tipoCaja: 'PRINCIPAL' } })).pvId;
    const now = new Date();
    await prisma.periodoContable.create({ data: { tenantId, tipo: 'MENSUAL', estado: 'ABIERTO',
      fechaInicio: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)),
      fechaFin: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0, 23, 59, 59, 999)) } });
    const series = (prefijo: string, activa: boolean, esPorDefecto: boolean) => inTenant(() => prisma.serieFacturacion.create({ data: { tenantId, prefijo, descripcion: prefijo, activa, esPorDefecto } }));
    const defaults = () => inTenant(() => prisma.serieFacturacion.findMany({ where: { tenantId, esPorDefecto: true }, orderBy: { prefijo: 'asc' } }));
    const reserve = () => inTenant(() => prisma.$transaction(tx => resolverSerieYNumero(tx, tenantId)));
    const bill = async () => {
      const ventaId = (await inTenant(() => prisma.venta.create({ data: { tenantId, clienteId, puntoDeVentaId: pvId, cantidad: 1, total: 100, estado: 'ENTREGADA' } }))).ventaId;
      const result = await inTenant(() => VentaLifecycleService.facturarVenta({ ventaId, input: { tipoVencimiento: 'plazo' }, user: actor }));
      return { ventaId, facturaId: result.facturaId };
    };
    return { tenantId, actor, inTenant, series, defaults, reserve, bill };
  });
}
describe('R30 ordinary invoice and series business rules (disposable PG)', () => {
  it.each(['PAGADA','ANULADA'] as const)('#221 existing credit invoice cannot change label to %s without economic workflow', async estado => {
    const f = await fixture();
    await f.series('FV', true, true);
    const { facturaId, ventaId } = await f.bill();
    const before = await f.inTenant(() => prisma.cuentaPorCobrar.findUniqueOrThrow({ where: { facturaId } }));
    expect(await updateFacturaAction({ facturaId, estado })).toMatchObject({ success: false });
    expect(await f.inTenant(() => prisma.factura.findUniqueOrThrow({ where: { idFactura: facturaId } }))).toMatchObject({ estado: 'PENDIENTE' });
    expect(await f.inTenant(() => prisma.cuentaPorCobrar.findUniqueOrThrow({ where: { facturaId } }))).toEqual(before);
    expect(await f.inTenant(() => prisma.venta.findUniqueOrThrow({ where: { ventaId } }))).toMatchObject({ estado: 'FACTURADA' });
    expect(await f.inTenant(() => prisma.reconciliacionVenta.count({ where: { ventaId } }))).toBe(0);
  });
  it('#221 same state and descriptive metadata remain allowed', async () => {
    const f = await fixture();
    await f.series('FV', true, true);
    const { facturaId } = await f.bill();
    expect(await updateFacturaAction({ facturaId, estado: 'PENDIENTE', observaciones: 'Nota de prueba' })).toMatchObject({ success: true });
    expect(await f.inTenant(() => prisma.factura.findUniqueOrThrow({ where: { idFactura: facturaId } }))).toMatchObject({ estado: 'PENDIENTE', observaciones: 'Nota de prueba' });
  });
  it('#221 ordinary real collection still settles invoice and preserves terminal state', async () => {
    const f = await fixture();
    await f.series('FV', true, true);
    const { facturaId, ventaId } = await f.bill();
    const cuenta = await f.inTenant(() => prisma.cuentaBancaria.create({ data: { tenantId: f.tenantId, nombreBanco: 'Fixture', numeroCuenta: randomUUID(), tipoCuenta: 'EFECTIVO', moneda: 'CUP' } }));
    const tipo = await f.inTenant(() => prisma.tipoPago.create({ data: { tenantId: f.tenantId, nombre: randomUUID(), cuentaDefecto: cuenta.cuentaId } }));
    await f.inTenant(() => AccountingReconciliationService.reconcileSale({ user: f.actor, input: { ventaId, cuentaId: cuenta.cuentaId, tipoPagoId: tipo.tipoId, monto: 100, moneda: 'CUP', idempotencyKey: randomUUID() } }));
    expect(await f.inTenant(() => prisma.factura.findUniqueOrThrow({ where: { idFactura: facturaId } }))).toMatchObject({ estado: 'PAGADA' });
    expect(await updateFacturaAction({ facturaId, estado: 'PENDIENTE' })).toMatchObject({ success: false, error: { code: 'FACTURA_ESTADO_ECONOMICO' } });
    expect(await updateFacturaAction({ facturaId, estado: 'PAGADA', observaciones: 'Comprobante revisado' })).toMatchObject({ success: true });
    expect(await f.inTenant(() => prisma.factura.findUniqueOrThrow({ where: { idFactura: facturaId } }))).toMatchObject({ estado: 'PAGADA', observaciones: 'Comprobante revisado' });
  });
  it('#222 failed replacement retains previous default', async () => {
    const f = await fixture();
    const old = await f.series('OLD', true, true);
    ctx.failPrefix = 'FAIL';
    try {
      expect(await createSerieFacturacionAction({ prefijo: 'FAIL', descripcion: 'Synthetic failure', esPorDefecto: true })).toMatchObject({ success: false });
      expect((await f.defaults()).map(s => s.serieId)).toEqual([old.serieId]);
      expect(await f.inTenant(() => prisma.serieFacturacion.count({ where: { tenantId: f.tenantId } }))).toBe(1);
    } finally { ctx.failPrefix = null; }
  });
  it('#222 concurrent ordinary replacements retain at most one default', async () => {
    const f = await fixture();
    await f.series('OLD', true, true);
    const results = await Promise.all(['A','B'].map(prefijo => createSerieFacturacionAction({ prefijo, descripcion: prefijo, esPorDefecto: true })));
    expect(results.map(r => r.success)).toEqual([true,true]);
    expect(await f.defaults()).toHaveLength(1);
    expect(await f.inTenant(() => prisma.serieFacturacion.count({ where: { tenantId: f.tenantId } }))).toBe(3);
  });
  it('#223 real delivered invoice chooses active fallback over archived default', async () => {
    const f = await fixture();
    const archived = await f.series('OLD', false, true), active = await f.series('NEW', true, false);
    const { facturaId } = await f.bill();
    expect(await f.inTenant(() => prisma.factura.findUniqueOrThrow({ where: { idFactura: facturaId } }))).toMatchObject({ serieId: active.serieId, numeroFactura: 'NEW-000001' });
    expect(await f.inTenant(() => prisma.serieFacturacion.findUniqueOrThrow({ where: { serieId: archived.serieId } }))).toMatchObject({ activa: false, consecutivo: 1 });
  });
  it('#223 resolver refuses archived-only history without consuming numbers', async () => {
    const f = await fixture();
    const archived = await f.series('OLD', false, true);
    await expect(f.reserve()).rejects.toThrow();
    expect(await f.inTenant(() => prisma.serieFacturacion.findUniqueOrThrow({ where: { serieId: archived.serieId } }))).toMatchObject({ activa: false, consecutivo: 1 });
  });
  it('#223 new tenant with no series retains original FV initialization', async () => {
    const f = await fixture();
    expect(await f.reserve()).toMatchObject({ numeroFactura: 'FV-000001', numeroConsecutivo: 1 });
    expect(await f.defaults()).toMatchObject([{ prefijo: 'FV', activa: true, consecutivo: 2 }]);
  });
});
