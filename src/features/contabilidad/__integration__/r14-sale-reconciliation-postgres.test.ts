import { NextRequest } from 'next/server';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { assertDisposableDatabase, assertDisposableDatabaseIdentity } from '../../../../scripts/ci/disposable-database.mjs';
import { prisma } from '@/lib/prisma';
import { withTestTenant } from '@/lib/db/tenant-context';
import { authenticateUser, type AuthenticatedUser } from '@/lib/auth-middleware';
import { POST as legacyPost } from '@/app/api/contabilidad/reconciliacion/ventas/route';
import { getCurrentUser } from '@/lib/server-actions/get-current-user';
import { AccountingReconciliationService, type SaleReconciliationInput } from '../services/accounting-reconciliation-service';
import { reconciliarVentaAction } from '../actions-reconciliacion';
import { getEsperadosArqueoAction, realizarArqueoAction } from '@/features/arqueo-caja/actions';

assertDisposableDatabase(process.env);
vi.mock('@/lib/server-actions/get-current-user');
vi.mock('@/lib/auth-middleware', async original => ({ ...await original<typeof import('@/lib/auth-middleware')>(), authenticateUser: vi.fn() }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/services/audit-log-service', () => ({ AuditLogService: { log: vi.fn(async () => null) } }));

const prefix = `r14-${randomUUID()}`;
let tenantId = '', userId = '', pvId = '', clienteId = '', serieId = '', cuentaId = '', usdId = '', tipoPagoId = '', turnoId = '';
let safe = false;
const actor = (): AuthenticatedUser => ({
  userId, name: prefix, email: `${prefix}@test.local`, role: 'admin', isActive: true,
  tenantId, tenantRole: 'manager', planFeatures: { contabilidad: true, 'cuentas-cobrar':true }, permissions: new Set(['financiero.contabilidad.acceder']),
});
const date = '2098-07-15T12:00:00.000Z';

async function sale(total = 100) {
  const venta = await prisma.venta.create({ data: {
    tenantId, puntoDeVentaId: pvId, clienteId, cantidad: 1, total, metodoPago: 'CREDITO',
    montoCredito: total, estado: 'FACTURADA',
  } });
  const factura = await prisma.factura.create({ data: {
    tenantId, serieId, numeroFactura: randomUUID(), ventaId: venta.ventaId, clienteId,
    subtotal: total, total, creadoPor: userId,
  } });
  const cxc = await prisma.cuentaPorCobrar.create({ data: {
    tenantId, clienteId, facturaId: factura.idFactura, montoDeuda: total,
  } });
  return { ventaId: venta.ventaId, cxcId: cxc.id };
}
const pay = (ventaId: string, monto: number, key = randomUUID(), account = cuentaId) =>
  ({ ventaId, monto, cuentaId: account, tipoPagoId, moneda: 'CUP', fechaReconciliacion: date, idempotencyKey: key });
const mobile = (input: SaleReconciliationInput) =>
  withTestTenant(tenantId, () => AccountingReconciliationService.reconcileSale({ input, user: actor() }));

beforeAll(async () => {
  const [identity] = await prisma.$queryRaw<Array<{ databaseName: string; roleName: string; serverPort: number }>>`
    SELECT current_database() AS "databaseName", current_user AS "roleName", inet_server_port() AS "serverPort"
  `;
  assertDisposableDatabaseIdentity(identity, process.env);
  safe = true;
  tenantId = (await prisma.tenant.create({ data: { nombre: prefix, slug: prefix } })).tenantId;
  userId = (await prisma.user.create({ data: { name: prefix, email: actor().email, password: 'synthetic-only' } })).userId;
  await withTestTenant(tenantId, async () => {
    pvId = (await prisma.puntoDeVenta.create({ data: { tenantId, nombre: prefix } })).pvId;
    clienteId = (await prisma.cliente.create({ data: { tenantId, nombre: prefix } })).clienteId;
    serieId = (await prisma.serieFacturacion.create({ data: { tenantId, prefijo: prefix, descripcion: prefix } })).serieId;
    cuentaId = (await prisma.cuentaBancaria.create({ data: {
      tenantId, nombreBanco: prefix, numeroCuenta: prefix, tipoCuenta: 'CORRIENTE', moneda: 'CUP',
    } })).cuentaId;
    usdId = (await prisma.cuentaBancaria.create({ data: {
      tenantId, nombreBanco: prefix, numeroCuenta: prefix+'-usd', tipoCuenta: 'CORRIENTE', moneda: 'USD',
    } })).cuentaId;
    tipoPagoId = (await prisma.tipoPago.create({ data: { tenantId, nombre: prefix, requiereCuenta: false } })).tipoId;
    turnoId = (await prisma.turnoPuntoVenta.create({ data: { tenantId, puntoDeVentaId: pvId, estado: 'ABIERTO', fondoInicialCup: 0, fondoInicialUsd: 0 } })).id;
    await prisma.periodoContable.create({ data: { tenantId, tipo: 'MENSUAL', estado: 'ABIERTO', fechaInicio: new Date('2098-07-01'), fechaFin: new Date('2098-07-31T23:59:59Z') } });
  });
  vi.mocked(getCurrentUser).mockImplementation(async () => actor());
  vi.mocked(authenticateUser).mockImplementation(async () => ({ user: actor() }));
});

afterAll(async () => {
  if (!safe) return;
  await prisma.arqueoCaja.deleteMany({ where: { tenantId } });
  await prisma.reconciliacionVenta.deleteMany({ where: { tenantId } });
  await prisma.cuentaPorCobrar.deleteMany({ where: { tenantId } });
  await prisma.factura.deleteMany({ where: { tenantId } });
  await prisma.venta.deleteMany({ where: { tenantId } });
  await prisma.turnoPuntoVenta.deleteMany({ where: { tenantId } });
  await prisma.tipoPago.deleteMany({ where: { tenantId } });
  await prisma.cuentaBancaria.deleteMany({ where: { tenantId } });
  await prisma.serieFacturacion.deleteMany({ where: { tenantId } });
  await prisma.cliente.deleteMany({ where: { tenantId } });
  await prisma.puntoDeVenta.deleteMany({ where: { tenantId } });
  await prisma.periodoCache.deleteMany({ where: { tenantId } });
  await prisma.periodoContable.deleteMany({ where: { tenantId } });
  await prisma.tenant.deleteMany({ where: { tenantId } });
  await prisma.user.deleteMany({ where: { userId } });
});

describe('TLA R14 real PostgreSQL', () => {
  it.each(['web', 'mobile'] as const)('45 updates every partial settlement via %s', async path => {
    const { ventaId, cxcId } = await sale();
    for (const monto of [30,30]) {
      const input = pay(ventaId,monto);
      if (path === 'web') expect((await reconciliarVentaAction(input)).success).toBe(true);
      else await mobile(input);
    }
    const cxc = await prisma.cuentaPorCobrar.findUniqueOrThrow({ where: { id:cxcId } });
    expect(cxc.estado).toBe('PARCIAL');
    expect(Number(cxc.montoPagado)).toBe(60);
    await mobile(pay(ventaId,40));
    const settled = await prisma.cuentaPorCobrar.findUniqueOrThrow({ where: { id:cxcId } });
    expect(settled.estado).toBe('PAGADA');
    expect(Number(settled.montoPagado)).toBe(100);
  });

  it('46 a lost response and parallel retry commit exactly one payment', async () => {
    const { ventaId } = await sale();
    const input = pay(ventaId,100);
    const before = (await prisma.cuentaBancaria.findUniqueOrThrow({ where: { cuentaId } })).saldo;
    const [first,second] = await Promise.all([mobile(input),mobile(input)]);
    expect((await mobile(input)).reconciliacionId).toBe(first.reconciliacionId);
    expect(second.reconciliacionId).toBe(first.reconciliacionId);
    await expect(mobile({ ...input, monto:99 })).rejects.toMatchObject({ code:'IDEMPOTENCIA_CONFLICTO' });
    await expect(mobile(pay(ventaId,1))).rejects.toMatchObject({ code:'VALIDATION_ERROR' });
    expect(await prisma.reconciliacionVenta.count({ where: { ventaId, tenantId } })).toBe(1);
    expect((await prisma.cuentaBancaria.findUniqueOrThrow({ where: { cuentaId } })).saldo-before).toBe(100);
  });

  it('47 values treasury in the bank currency and CxC in functional CUP', async () => {
    const { ventaId,cxcId } = await sale(1000);
    const input = { ...pay(ventaId,1000,randomUUID(),usdId), tasaCambioCuenta: 0.1 };
    const result = await mobile(input);
    expect((await prisma.cuentaBancaria.findUniqueOrThrow({ where: { cuentaId:usdId } })).saldo).toBe(100);
    expect(Number(result.montoCuenta)).toBe(100);
    expect(result.monedaCuenta).toBe('USD');
    expect(Number((await prisma.cuentaPorCobrar.findUniqueOrThrow({ where: { id:cxcId } })).montoPagado)).toBe(1000);
  });

  it('rejects missing FX rates and missing key before treasury changes', async () => {
    const { ventaId } = await sale(1000);
    const before = (await prisma.cuentaBancaria.findUniqueOrThrow({ where: { cuentaId:usdId } })).saldo;
    await expect(mobile(pay(ventaId,1000,randomUUID(),usdId))).rejects.toMatchObject({ code:'VALIDATION_ERROR' });
    await expect(mobile({ ...pay(ventaId,1000), idempotencyKey:'' })).rejects.toMatchObject({ code:'VALIDATION_ERROR' });
    expect(await prisma.reconciliacionVenta.count({ where: { tenantId,ventaId } })).toBe(0);
    expect((await prisma.cuentaBancaria.findUniqueOrThrow({ where: { cuentaId:usdId } })).saldo).toBe(before);
  });

  it('46 legacy API also returns the same logical partial payment on replay', async () => {
    const { ventaId } = await sale();
    const input = pay(ventaId,30);
    const post = () => withTestTenant(tenantId, () => legacyPost(new NextRequest(
      'http://localhost/api/contabilidad/reconciliacion/ventas',
      { method:'POST', body:JSON.stringify(input) },
    )));
    const first = await post();
    const second = await post();
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect((await second.json()).reconciliacion.reconciliacionId).toBe((await first.json()).reconciliacion.reconciliacionId);
    expect(await prisma.reconciliacionVenta.count({ where: { tenantId,ventaId } })).toBe(1);
  });

  it('47 legacy API distinguishes bank and functional values', async () => {
    const { ventaId } = await sale(1000);
    const before = (await prisma.cuentaBancaria.findUniqueOrThrow({ where: { cuentaId:usdId } })).saldo;
    const response = await withTestTenant(tenantId, () => legacyPost(new NextRequest(
      'http://localhost/api/contabilidad/reconciliacion/ventas',
      { method:'POST', body:JSON.stringify({ ...pay(ventaId,1000,randomUUID(),usdId), tasaCambioCuenta:0.1 }) },
    )));
    expect(response.status).toBe(201);
    const row = await prisma.reconciliacionVenta.findFirstOrThrow({ where: { tenantId,ventaId } });
    expect(Number(row.montoCuenta)).toBe(100);
    expect(Number(row.montoConvertido)).toBe(1000);
    expect((await prisma.cuentaBancaria.findUniqueOrThrow({ where: { cuentaId:usdId } })).saldo-before).toBe(100);
  });

  it('keeps fractional functional payments exact across two foreign-currency partials', async () => {
    const { ventaId,cxcId } = await sale(1);
    for (let i=0;i<2;i++) {
      await mobile({ ...pay(ventaId,0.1,randomUUID(),usdId), moneda:'USD', tasaCambio:3 });
    }
    const row = await prisma.cuentaPorCobrar.findUniqueOrThrow({ where:{ id:cxcId } });
    expect(row.montoPagado.toString()).toBe('0.6');
  });

  it('legacy internal transfer keeps both bank effects exactly once', async () => {
    const { ventaId } = await sale();
    const destino = await prisma.cuentaBancaria.create({ data:{
      tenantId, nombreBanco:prefix+'-destination', numeroCuenta:prefix+'-destination', tipoCuenta:'CORRIENTE', moneda:'CUP',
    } });
    const tipo = await prisma.tipoPago.create({ data:{ tenantId,nombre:prefix+'-transfer',requiereCuenta:true,cuentaDefecto:cuentaId } });
    const before = (await prisma.cuentaBancaria.findUniqueOrThrow({ where:{ cuentaId } })).saldo;
    const input = { ...pay(ventaId,30,randomUUID(),destino.cuentaId), tipoPagoId:tipo.tipoId };
    const post = () => withTestTenant(tenantId, () => legacyPost(new NextRequest(
      'http://localhost/api/contabilidad/reconciliacion/ventas',
      { method:'POST',body:JSON.stringify(input) },
    )));
    expect((await post()).status).toBe(201);
    expect((await post()).status).toBe(201);
    expect((await prisma.cuentaBancaria.findUniqueOrThrow({ where:{ cuentaId } })).saldo).toBe(before-30);
    expect((await prisma.cuentaBancaria.findUniqueOrThrow({ where:{ cuentaId:destino.cuentaId } })).saldo).toBe(30);
    expect(await prisma.reconciliacionVenta.count({ where:{ tenantId,ventaId } })).toBe(1);
  });

  it('the same logical key is isolated between two tenants', async () => {
    const key = randomUUID();
    const own = await sale();
    const first = await mobile(pay(own.ventaId,20,key));
    const other = await prisma.tenant.create({ data:{ nombre:prefix+'-other',slug:prefix+'-other' } });
    try {
      const otherPv = await prisma.puntoDeVenta.create({ data:{ tenantId:other.tenantId,nombre:prefix } });
      const otherBank = await prisma.cuentaBancaria.create({ data:{ tenantId:other.tenantId,nombreBanco:prefix,numeroCuenta:prefix,tipoCuenta:'CORRIENTE',moneda:'CUP' } });
      const otherType = await prisma.tipoPago.create({ data:{ tenantId:other.tenantId,nombre:prefix,requiereCuenta:false } });
      const otherSale = await prisma.venta.create({ data:{ tenantId:other.tenantId,puntoDeVentaId:otherPv.pvId,cantidad:1,total:100 } });
      await prisma.periodoContable.create({ data:{ tenantId:other.tenantId,tipo:'MENSUAL',estado:'ABIERTO',fechaInicio:new Date('2098-07-01'),fechaFin:new Date('2098-07-31T23:59:59Z') } });
      const second = await withTestTenant(other.tenantId, () => AccountingReconciliationService.reconcileSale({
        input: { ...pay(otherSale.ventaId,20,key,otherBank.cuentaId),tipoPagoId:otherType.tipoId },
        user: { ...actor(),tenantId:other.tenantId },
      }));
      expect(second.reconciliacionId).not.toBe(first.reconciliacionId);
      expect((await prisma.cuentaBancaria.findUniqueOrThrow({ where:{ cuentaId:otherBank.cuentaId } })).saldo).toBe(20);
    } finally {
      const tid=other.tenantId;
      await prisma.reconciliacionVenta.deleteMany({where:{tenantId:tid}});
      await prisma.venta.deleteMany({where:{tenantId:tid}});
      await prisma.tipoPago.deleteMany({where:{tenantId:tid}});
      await prisma.cuentaBancaria.deleteMany({where:{tenantId:tid}});
      await prisma.puntoDeVenta.deleteMany({where:{tenantId:tid}});
      await prisma.periodoCache.deleteMany({where:{tenantId:tid}});
      await prisma.periodoContable.deleteMany({where:{tenantId:tid}});
      await prisma.tenant.deleteMany({where:{tenantId:tid}});
    }
  });

  it('48 persists the same mixed transfer total as the preview', async () => {
    await prisma.venta.create({ data: { tenantId, puntoDeVentaId:pvId, turnoId, cantidad:1, total:500,
      metodoPago:'MIXTO', montoEfectivo:100, montoTransferencia:400, estado:'ENTREGADA' } });
    const preview = await getEsperadosArqueoAction(turnoId);
    expect(preview.success && preview.data?.esperadoTransferencia).toBe(400);
    const result = await realizarArqueoAction({ turnoId, totalTransferencia:400 } as never);
    expect(result.success).toBe(true);
    const row = await prisma.arqueoCaja.findFirstOrThrow({ where: { tenantId,turnoId } });
    expect(row.esperadoTransferencia).toBe(400);
  });
});
