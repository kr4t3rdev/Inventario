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
import { updateCuentaPorCobrarAction, anularCuentaPorCobrarAction } from '../actions-cuentas';
import { AccountingAccountsService } from '../services/accounting-accounts-service';
import { cerrarTurnoAction } from '@/features/turnos-pos/actions';
import { POST as closeMobile } from '@/app/api/mobile/pos/turnos/cerrar/route';

assertDisposableDatabase(process.env);
vi.mock('@/lib/server-actions/get-current-user');
vi.mock('@/lib/auth-middleware', async original => ({ ...await original<typeof import('@/lib/auth-middleware')>(), authenticateUser: vi.fn() }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/services/audit-log-service', () => ({ AuditLogService: { log: vi.fn(async () => null) } }));

const prefix = `r15-${randomUUID()}`;
let tenantId = '', userId = '', pvId = '', clienteId = '', serieId = '', cuentaId = '', tipoPagoId = '';
let safe = false;
const actor = (): AuthenticatedUser => ({
  userId, name: prefix, email: `${prefix}@test.local`, role: 'admin', isActive: true,
  tenantId, tenantRole: 'manager', planFeatures: { contabilidad: true, 'cuentas-cobrar':true, 'turnos-pos':true }, permissions: new Set(['financiero.contabilidad.acceder']),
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
    tipoPagoId = (await prisma.tipoPago.create({ data: { tenantId, nombre: prefix, requiereCuenta: false } })).tipoId;
    await prisma.periodoContable.create({ data: { tenantId, tipo: 'MENSUAL', estado: 'ABIERTO', fechaInicio: new Date('2098-07-01'), fechaFin: new Date('2098-07-31T23:59:59Z') } });
  });
  vi.mocked(getCurrentUser).mockImplementation(async () => actor());
  vi.mocked(authenticateUser).mockImplementation(async () => ({ user: actor() }));
});

afterAll(async () => {
  if (!safe) return;
  await prisma.arqueoCaja.deleteMany({ where: { tenantId } });
  await prisma.devolucionVenta.deleteMany({ where: { tenantId } });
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


const waitFor = async (check: () => Promise<boolean>) => {
  for (let i = 0; i < 100; i++) {
    if (await check()) return;
    await new Promise(resolve => setTimeout(resolve, 30));
  }
  throw new Error('No se alcanzó la barrera PostgreSQL');
};
const bankBalance = async () => (await prisma.cuentaBancaria.findUniqueOrThrow({ where: { cuentaId } })).saldo;
const legacy = (input: SaleReconciliationInput) => withTestTenant(tenantId, () => legacyPost(new NextRequest(
  'http://localhost/api/contabilidad/reconciliacion/ventas', { method: 'POST', body: JSON.stringify(input) },
)));

describe('TLA R15 PostgreSQL', () => {
  it('49 rechaza cambios financieros genéricos sin liquidación', async () => {
    const { ventaId, cxcId } = await sale();
    const before = await bankBalance();
    for (const change of [{ estado: 'PAGADA' as const, montoPagado: 100 }, { montoDeuda: 50 }, { montoPagado: 30 }]) {
      const result = await updateCuentaPorCobrarAction({ id: cxcId, ...change });
      expect(result.success).toBe(false);
    }
    const row = await prisma.cuentaPorCobrar.findUniqueOrThrow({ where: { id: cxcId } });
    expect([row.estado, Number(row.montoDeuda), Number(row.montoPagado)]).toEqual(['PENDIENTE', 100, 0]);
    expect(await bankBalance()).toBe(before);
    expect(await prisma.reconciliacionVenta.count({ where: { tenantId, ventaId } })).toBe(0);
    expect((await updateCuentaPorCobrarAction({ id: cxcId, estado: 'PENDIENTE', montoDeuda: 100, montoPagado: 0, fechaVencimiento: date })).success).toBe(true);
  });

  it('50 no resucita la CxC si el cobro y anulación se solapan', async () => {
    const { ventaId, cxcId } = await sale();
    const before = await bankBalance();
    let paying: Promise<unknown> | undefined;
    let annulling: Promise<unknown> | undefined;
    let annulled = false;
    await prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT 1 FROM "CuentaBancaria" WHERE "cuentaId" = ${cuentaId} FOR UPDATE`;
      // El cobro toma primero el lock contable y lee la CxC; lo detenemos en el banco.
      paying = mobile(pay(ventaId, 30));
      await waitFor(async () => {
        const [row] = await prisma.$queryRaw<Array<{ blocked: bigint }>>`
          SELECT count(*) AS blocked FROM pg_stat_activity
          WHERE datname = current_database() AND wait_event_type = 'Lock'
            AND query LIKE '%CuentaBancaria%FOR UPDATE%'
        `;
        return Number(row.blocked) > 0;
      });
      annulling = anularCuentaPorCobrarAction({ id: cxcId }).then(result => {
        annulled = true;
        expect(result.success).toBe(true);
      });
      await waitFor(async () => {
        if (annulled) return true;
        const [row] = await prisma.$queryRaw<Array<{ blocked: bigint }>>`
          SELECT count(*) AS blocked FROM pg_stat_activity
          WHERE datname = current_database() AND wait_event_type = 'Lock'
            AND query LIKE '%pg_advisory_xact_lock%'
        `;
        return Number(row.blocked) > 0;
      });
    }, { timeout: 15000 });
    await Promise.all([paying, annulling]);
    const row = await prisma.cuentaPorCobrar.findUniqueOrThrow({ where: { id: cxcId } });
    expect(row.estado).toBe('ANULADA');
    expect(Number(row.montoPagado)).toBe(30);
    expect(await bankBalance()).toBe(before + 30);
  }, 20000);

  it('50 rechaza cobro posterior a anulación en ambas rutas', async () => {
    const { ventaId, cxcId } = await sale();
    expect((await anularCuentaPorCobrarAction({ id: cxcId })).success).toBe(true);
    const before = await bankBalance();
    await expect(mobile(pay(ventaId, 30))).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    expect((await legacy(pay(ventaId, 30))).status).toBe(409);
    expect(await bankBalance()).toBe(before);
    expect(await prisma.reconciliacionVenta.count({ where: { tenantId, ventaId } })).toBe(0);
    expect((await prisma.cuentaPorCobrar.findUniqueOrThrow({ where: { id: cxcId } })).estado).toBe('ANULADA');
  });

  it('51 totaliza saldo pendiente y no deuda bruta', async () => {
    const before = (await AccountingAccountsService.getReceivablesMetrics({ tenantId })).totalPendiente;
    const { ventaId } = await sale();
    await mobile(pay(ventaId, 30));
    expect((await AccountingAccountsService.getReceivablesMetrics({ tenantId })).totalPendiente - before).toBe(70);
    await mobile(pay(ventaId, 70));
    expect((await AccountingAccountsService.getReceivablesMetrics({ tenantId })).totalPendiente).toBe(before);
  });

  it('51 aísla el saldo funcional de cuentas entre tenants', async () => {
    const before = (await AccountingAccountsService.getReceivablesMetrics({ tenantId })).totalPendiente;
    const other = await prisma.tenant.create({ data: { nombre: prefix + '-other', slug: prefix + '-other' } });
    try {
      const client = await prisma.cliente.create({ data: { tenantId: other.tenantId, nombre: prefix } });
      await prisma.cuentaPorCobrar.create({ data: { tenantId: other.tenantId, clienteId: client.clienteId,
        montoDeuda: 100, montoPagado: 30, estado: 'PARCIAL', monedaOriginal: 'USD',
        monedaFuncional: 'CUP', montoDeudaFuncional: 2400, montoPagadoFuncional: 720 } });
      expect((await AccountingAccountsService.getReceivablesMetrics({ tenantId: other.tenantId })).totalPendiente).toBe(1680);
      expect((await AccountingAccountsService.getReceivablesMetrics({ tenantId })).totalPendiente).toBe(before);
    } finally {
      await prisma.cuentaPorCobrar.deleteMany({ where: { tenantId: other.tenantId } });
      await prisma.cliente.deleteMany({ where: { tenantId: other.tenantId } });
      await prisma.tenant.deleteMany({ where: { tenantId: other.tenantId } });
    }
  });

  it.each(['web', 'mobile'] as const)('52 cierre %s con 500 centavos y fondo 10000', async path => {
    const shiftPv = await prisma.puntoDeVenta.create({ data: { tenantId, nombre: prefix + path } });
    const turno = await prisma.turnoPuntoVenta.create({ data: {
      tenantId, puntoDeVentaId: shiftPv.pvId, fondoInicialCup: 10000, estado: 'ABIERTO',
    } });
    await prisma.venta.create({ data: { tenantId, puntoDeVentaId: shiftPv.pvId, turnoId: turno.id,
      cantidad: 1, total: 500, metodoPago: 'EFECTIVO', montoEfectivo: 500, estado: 'ENTREGADA' } });
    const arqueo = await prisma.arqueoCaja.create({ data: {
      tenantId, puntoDeVentaId: shiftPv.pvId, turnoId: turno.id, totalEfectivoCup: 10502, esperadoEfectivoCup: 500,
    } });
    const close = async () => path === 'web'
      ? (await cerrarTurnoAction({ turnoId: turno.id })).success
      : (await closeMobile(new Request('http://localhost/api/mobile/pos/turnos/cerrar', {
        method: 'POST', body: JSON.stringify({ turnoId: turno.id }),
      }))).ok;
    expect(await close()).toBe(false);
    expect((await prisma.turnoPuntoVenta.findUniqueOrThrow({ where: { id: turno.id } })).estado).toBe('ABIERTO');
    await prisma.arqueoCaja.update({ where: { id: arqueo.id }, data: { totalEfectivoCup: 10500 } });
    expect(await close()).toBe(true);
    expect((await prisma.turnoPuntoVenta.findUniqueOrThrow({ where: { id: turno.id } })).estado).toBe('CERRADO');
  });
  it.each(['web', 'mobile'] as const)('52 admite un arqueo neto %s después de un reembolso registrado', async path => {
    const shiftPv = await prisma.puntoDeVenta.create({ data: { tenantId, nombre: prefix + '-refund-' + path } });
    const turno = await prisma.turnoPuntoVenta.create({ data: { tenantId, puntoDeVentaId: shiftPv.pvId, fondoInicialCup: 10000 } });
    const venta = await prisma.venta.create({ data: { tenantId, puntoDeVentaId: shiftPv.pvId, turnoId: turno.id,
      cantidad: 1, total: 500, metodoPago: 'MIXTO', montoEfectivo: 300, montoTransferencia: 200, estado: 'ENTREGADA' } });
    await prisma.devolucionVenta.create({ data: { tenantId, ventaId: venta.ventaId, turnoReembolsoId: turno.id,
      subtotal: 100, descuento: 0, total: 100, montoReembolsado: 100, createdById: userId } });
    await prisma.arqueoCaja.create({ data: { tenantId, puntoDeVentaId: shiftPv.pvId, turnoId: turno.id,
      totalEfectivoCup: 10200, totalTransferencia: 200, esperadoEfectivoCup: 200, esperadoTransferencia: 200 } });
    const result = path === 'web'
      ? (await cerrarTurnoAction({ turnoId: turno.id })).success
      : (await closeMobile(new Request('http://localhost/api/mobile/pos/turnos/cerrar', {
        method: 'POST', body: JSON.stringify({ turnoId: turno.id }),
      }))).ok;
    expect(result).toBe(true);
    expect((await prisma.turnoPuntoVenta.findUniqueOrThrow({ where: { id: turno.id } })).estado).toBe('CERRADO');
  });

});
