import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { assertDisposableDatabase, assertDisposableDatabaseIdentity } from '../../../../scripts/ci/disposable-database.mjs';
import { prisma } from '@/lib/prisma';
import { withTestTenant } from '@/lib/db/tenant-context';
import { AccountingReconciliationService } from '@/features/contabilidad/services/accounting-reconciliation-service';
import { acquireAccountingTenantLock } from '@/features/contabilidad/services/accounting-tenant-lock-service';
import { seedPlanContable, seedPlantillasGlobales } from '@/features/contabilidad-formal/services/seed-plan-contable';
import { VentaLifecycleService } from '../services/venta-lifecycle-service';
import type { AuthenticatedUser } from '@/lib/auth-middleware';
import type { FacturarVentaInput } from '../schemas';

assertDisposableDatabase(process.env);
vi.mock('@/features/turnos-pos', () => ({ getOrCreateTurnoActivo: vi.fn() }));
let tenantId = '', userId = '', pvId = '', clienteId = '', serieId = '';
const actor = (): AuthenticatedUser => ({
  tenantId, userId, name: 'Fixture', email: 'fixture@test.invalid', role: 'regularUser', isActive: true,
  tenantRole: 'manager', planFeatures: { 'ventas-pedidos': true, facturacion: true, 'ventas-factura': true, 'cuentas-cobrar': true, contabilidad: true },
  permissions: new Set(['ventas.pedido.gestionar', 'financiero.conciliaciones.gestionar']),
});
const inTenant = <T>(action: () => Promise<T>) => withTestTenant(tenantId, action);
beforeEach(async () => {
  const [identity] = await prisma.$queryRaw<Array<{ databaseName: string; roleName: string; serverPort: number }>>`
    SELECT current_database() AS "databaseName", current_user AS "roleName", inet_server_port() AS "serverPort"`;
  assertDisposableDatabaseIdentity(identity, process.env);
  const prefix = 'r19-billing-' + randomUUID();
  tenantId = (await prisma.tenant.create({ data: { nombre: prefix, slug: prefix } })).tenantId;
  userId = (await prisma.user.create({ data: { name: prefix, email: prefix + '@test.invalid', password: 'fixture' } })).userId;
  pvId = (await prisma.puntoDeVenta.create({ data: { tenantId, nombre: prefix, tipoCaja: 'PRINCIPAL' } })).pvId;
  clienteId = (await prisma.cliente.create({ data: { tenantId, nombre: prefix } })).clienteId;
  serieId = (await prisma.serieFacturacion.create({ data: { tenantId, prefijo: prefix, descripcion: prefix, esPorDefecto: true } })).serieId;
  const now = new Date();
    await prisma.periodoContable.create({ data: { tenantId, tipo: 'MENSUAL', estado: 'ABIERTO',
      fechaInicio: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)),
      fechaFin: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0, 23, 59, 59, 999)) } });

});
async function delivery(total = 500) {
  return (await prisma.venta.create({ data: { tenantId, clienteId, puntoDeVentaId: pvId, cantidad: 1, total, estado: 'ENTREGADA' } })).ventaId;
}
async function account(tipoCuenta: 'EFECTIVO' | 'CORRIENTE', moneda = 'CUP') {
  const { cuentaId } = await prisma.cuentaBancaria.create({ data: { tenantId, nombreBanco: 'Fixture', numeroCuenta: randomUUID(), tipoCuenta, moneda } });
  await prisma.tipoPago.create({ data: { tenantId, nombre: randomUUID(), cuentaDefecto: cuentaId } });
  return cuentaId;
}
const bill = (ventaId: string, input: FacturarVentaInput) => inTenant(() => VentaLifecycleService.facturarVenta({ ventaId, input, user: actor() }));
async function assertUnchanged(ventaId: string) {
  expect(await prisma.venta.findUniqueOrThrow({ where: { ventaId } })).toMatchObject({ estado: 'ENTREGADA', metodoPago: null });
  expect(await prisma.factura.count({ where: { tenantId, ventaId } })).toBe(0);
  expect(await prisma.reconciliacionVenta.count({ where: { tenantId, ventaId } })).toBe(0);
  expect(await prisma.serieFacturacion.findUniqueOrThrow({ where: { serieId } })).toMatchObject({ consecutivo: 1 });
}
describe('R19 delivered billing', () => {
  it('72 implicit contado with demonstrated cash reconciles the sale', async () => {
    const ventaId = await delivery();
    const cuentaId = await account('EFECTIVO');
    const result = await bill(ventaId, { metodoPago: 'EFECTIVO', montoEfectivo: 500 });
    expect(await prisma.factura.findUniqueOrThrow({ where: { idFactura: result.facturaId } })).toMatchObject({ estado: 'PAGADA', cuentaBancariaId: cuentaId });
    const payment = await prisma.reconciliacionVenta.findFirstOrThrow({ where: { tenantId, ventaId } });
    expect(Number(payment.monto)).toBe(500);
    expect(await prisma.cuentaPorCobrar.count({ where: { tenantId } })).toBe(0);
  });
  it.each([{}, { metodoPago: 'CREDITO' }, { metodoPago: 'CREDITO', montoCredito: 500 }] as FacturarVentaInput[])('72 missing financial evidence rejects %j', async input => {
    const ventaId = await delivery();
    await account('EFECTIVO');
    await expect(bill(ventaId, input)).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    await assertUnchanged(ventaId);
  });
  it('72 zero invoice is paid without debt/reconciliation', async () => {
    const ventaId = await delivery(0);
    const result = await bill(ventaId, {});
    expect(await prisma.factura.findUniqueOrThrow({ where: { idFactura: result.facturaId } })).toMatchObject({ estado: 'PAGADA', fechaVencimiento: null });
    expect(await prisma.cuentaPorCobrar.count({ where: { tenantId } })).toBe(0);
    expect(await prisma.reconciliacionVenta.count({ where: { tenantId, ventaId } })).toBe(0);
  });
  it.each([{ metodoPago: 'EFECTIVO', montoEfectivo: 100 }, { metodoPago: 'EFECTIVO', montoEfectivo: 400, montoTarjeta: 100 }] as FacturarVentaInput[])
    ('73 contradicting amounts rejected %j', async input => {
      const ventaId = await delivery();
      await account('EFECTIVO');
      await expect(bill(ventaId, { ...input, tipoVencimiento: 'contra_pago' })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
      await assertUnchanged(ventaId);
    });
  it('74 cannot combine credit debt and card evidence', async () => {
    const ventaId = await delivery();
    await expect(bill(ventaId, { metodoPago: 'TARJETA', montoTarjeta: 500, tipoVencimiento: 'plazo' })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    await assertUnchanged(ventaId);
  });
  it.each([{ metodoPago: 'CREDITO', montoCredito: 0 }, { metodoPago: 'MIXTO', montoEfectivo: 400, montoCredito: 100 }] as FacturarVentaInput[])
    ('74 invalid credit specification fails before any write %j', async input => {
      const ventaId = await delivery();
      await expect(bill(ventaId, { ...input, tipoVencimiento: 'plazo' })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
      await assertUnchanged(ventaId);
    });
  it('72 already reconciled delivery is not automatically charged twice', async () => {
    const ventaId = await delivery(), cuentaId = await account('EFECTIVO');
    const { tipoId } = await prisma.tipoPago.findFirstOrThrow({ where: { tenantId, cuentaDefecto: cuentaId } });
    await inTenant(() => AccountingReconciliationService.reconcileSale({
      user: actor(), input: { ventaId, cuentaId, tipoPagoId: tipoId, monto: 500, moneda: 'CUP', idempotencyKey: randomUUID() },
    }));
    await expect(bill(ventaId, { metodoPago: 'EFECTIVO', montoEfectivo: 500, cuentaBancariaId: cuentaId }))
      .rejects.toMatchObject({ code: 'CONFLICT' });
    expect(await prisma.factura.count({ where: { tenantId, ventaId } })).toBe(0);
    expect(await prisma.reconciliacionVenta.count({ where: { tenantId, ventaId } })).toBe(1);
    expect(await prisma.venta.findUniqueOrThrow({ where: { ventaId } })).toMatchObject({ estado: 'ENTREGADA' });
  });
  it('74 explicit due date can establish implicit credit and exact debt', async () => {
    const ventaId = await delivery();
    const result = await bill(ventaId, { tipoVencimiento: 'plazo' });
    const cxc = await prisma.cuentaPorCobrar.findUniqueOrThrow({ where: { facturaId: result.facturaId } });
    expect(Number(cxc.montoDeuda)).toBe(500);
    expect(await prisma.venta.findUniqueOrThrow({ where: { ventaId } })).toMatchObject({ metodoPago: 'CREDITO', montoCredito: 500 });
  });
  it.each([['EFECTIVO', 'CORRIENTE', 'CUP'], ['TARJETA', 'EFECTIVO','CUP'], ['TRANSFERENCIA','CORRIENTE','USD']] as const)
    ('75 rejects %s with account %s %s', async (method, type, currency) => {
      const ventaId = await delivery(), cuentaId = await account(type, currency);
      const amounts = method === 'EFECTIVO' ? { montoEfectivo: 500 } : method === 'TARJETA' ? { montoTarjeta: 500 } : { montoTransferencia: 500 };
      await expect(bill(ventaId, { metodoPago: method, ...amounts, tipoVencimiento: 'contra_pago', cuentaBancariaId: cuentaId })).rejects.toMatchObject({ code: 'CONFIGURACION_COBRO_INVALIDA' });
      await assertUnchanged(ventaId);
    });
  it('75 card and transferencia share bank class with exact total', async () => {
    const ventaId = await delivery(), cuentaId = await account('CORRIENTE');
    const result = await bill(ventaId, { metodoPago: 'MIXTO', montoTarjeta: 200, montoTransferencia: 300, cuentaBancariaId: cuentaId });
    expect(await prisma.factura.findUniqueOrThrow({ where: { idFactura: result.facturaId } })).toMatchObject({ estado: 'PAGADA', cuentaBancariaId: cuentaId });
    expect(Number((await prisma.reconciliacionVenta.findFirstOrThrow({ where: { tenantId, ventaId } })).monto)).toBe(500);
  });
  it('78 billing and a competing reconciliation lock path finish without a cycle', async () => {
    const ventaId = await delivery();
    const cuentaId = await account('EFECTIVO');
    await prisma.moneda.upsert({ where: { codigo: 'CUP' }, create: { codigo: 'CUP', nombre: 'Peso cubano', simbolo: 'CUP' }, update: {} });
    await prisma.tenantAccountingPolicy.create({ data: { tenantId, functionalCurrencyCode: 'CUP', updatedBy: userId } });
    await prisma.tenantLicense.create({ data: { tenantId, activa: true, expiracion: new Date(Date.now() + 86400000), features: { 'contabilidad-formal': true } } });
    await prisma.$transaction(tx => seedPlanContable(tx, tenantId));
    await seedPlantillasGlobales(prisma);
    vi.stubEnv('CONTABILIDAD_FORMAL_MODE','enforce');
    let billing: Promise<unknown> | undefined;
    try {
      await prisma.$transaction(async tx => {
        const identity = JSON.stringify(['venta-mutation', tenantId, ventaId]);
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${identity},0))`;
        await acquireAccountingTenantLock(tx, tenantId);
        const [{ pid }] = await tx.$queryRaw<Array<{pid: number}>>`SELECT pg_backend_pid() AS pid`;
        billing = bill(ventaId, { metodoPago: 'EFECTIVO', montoEfectivo: 500, cuentaBancariaId: cuentaId, tipoVencimiento: 'contra_pago' })
          .then(value => value, error => error);
        let waiting = false;
        for (let i = 0; i < 100; i++) {
          const [{ n }] = await prisma.$queryRaw<Array<{ n: bigint }>>`SELECT count(*) AS n FROM pg_stat_activity WHERE ${pid} = ANY(pg_blocking_pids(pid)) AND wait_event_type = 'Lock'`;
          if (n > 0) { waiting = true; break; }
          await new Promise(resolve => setTimeout(resolve, 25));
        }
        expect(waiting).toBe(true);
        await tx.$queryRaw`SELECT "ventaId" FROM "Venta" WHERE "ventaId" = ${ventaId} FOR UPDATE`;
      }, { timeout: 15000 });
      expect(await billing).toMatchObject({ estado: 'FACTURADA' });
      expect(await prisma.reconciliacionVenta.count({ where: { tenantId, ventaId } })).toBe(1);
    } finally {
      await billing;
      vi.unstubAllEnvs();
    }
  }, 20000);
});
