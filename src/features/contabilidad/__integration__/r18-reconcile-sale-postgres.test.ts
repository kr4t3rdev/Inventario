import { POST as mobilePost } from '@/app/api/mobile/v1/accounting/reconciliation/sales/route';
import { POST as legacyPost } from '@/app/api/contabilidad/reconciliacion/ventas/route';
import { NextRequest } from 'next/server';
import { GET as debts, POST as collect } from '@/app/api/mobile/v1/collections/route';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { assertDisposableDatabase, assertDisposableDatabaseIdentity } from '../../../../scripts/ci/disposable-database.mjs';
import { prisma } from '@/lib/prisma';
import { withTestTenant } from '@/lib/db/tenant-context';
import { authenticateUser, type AuthenticatedUser } from '@/lib/auth-middleware';
import { getCurrentUser } from '@/lib/server-actions/get-current-user';
import { AccountingReconciliationService, type SaleReconciliationInput } from '../services/accounting-reconciliation-service';
import { reconciliarVentaAction, getVentasPendientesAction } from "../actions-reconciliacion";

assertDisposableDatabase(process.env);
vi.mock('@/lib/server-actions/get-current-user');
vi.mock('@/lib/auth-middleware', async original => ({ ...await original<typeof import('@/lib/auth-middleware')>(), authenticateUser: vi.fn() }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/services/audit-log-service', () => ({ AuditLogService: { log: vi.fn(async () => null) } }));

const prefix = `r18-reconcile-${randomUUID()}`;
let tenantId = '', userId = '', pvId = '', clienteId = '', serieId = '', cuentaId = '', tipoPagoId = '';
let safe = false;
const actor = (): AuthenticatedUser => ({
  userId, name: prefix, email: `${prefix}@test.local`, role: 'admin', isActive: true,
  tenantId, tenantRole: 'manager', planFeatures: { contabilidad: true, 'cuentas-cobrar':true, 'turnos-pos':true }, permissions: new Set(['financiero.contabilidad.acceder']),
});
const date = '2098-07-15T12:00:00.000Z';

it('recupera el abono móvil y rechaza otro con saldo anterior aunque haya crédito', async () => {
  const url = 'https://example.test/api/mobile/v1/collections';
  const { ventaId, cxcId } = await withTestTenant(tenantId, () => sale(100.5));
  await withTestTenant(tenantId, () => prisma.tipoPago.update({
    where: { tipoId: tipoPagoId }, data: { nombre: 'Transferencia', cuentaDefecto: cuentaId },
  }));
  const send = (key: string, saldo = 100.5, monto = 30.25) => collect(new NextRequest(url, {
    method: 'POST', headers: { 'Idempotency-Key': key },
    body: JSON.stringify({ ventaId, id: cxcId, saldo, monto, cuentaId, tipoPagoId,
      medio: 'TRANSFERENCIA', referencia: 'AB123', fecha: date, confirmado: true }),
  }));
  const key = randomUUID();
  const [first, replay] = await Promise.all([send(key), send(key)]);
  expect(first.status).toBe(200);
  expect(replay.status).toBe(200);
  expect(await replay.json()).toEqual(await first.json());
  expect((await send(key, 100.5, 31)).status).toBe(409);
  const stale = await send(randomUUID());
  expect(stale.status).toBe(422);
  expect(await stale.json()).toMatchObject({ code: 'SALDO_CAMBIO' });
  const snapshot = await (await debts(new NextRequest(url))).json();
  expect(snapshot.items).toContainEqual(expect.objectContaining({ id: cxcId, saldo: 70.25 }));
  expect(snapshot.applied).toContain(key);
  expect((await send(randomUUID(), 70.25, 70.25)).status).toBe(200);
  expect((await (await debts(new NextRequest(url))).json()).items)
    .not.toContainEqual(expect.objectContaining({ id: cxcId }));
});

it.each(['móvil', 'web'] as const)(
  'conserva un solo cobro cuando móvil y %s intentan cancelar la misma deuda',
  async (competitor) => {
    const { ventaId, cxcId } = await withTestTenant(tenantId, () => sale());
    await withTestTenant(tenantId, () => prisma.tipoPago.update({
      where: { tipoId: tipoPagoId }, data: { nombre: 'Transferencia', cuentaDefecto: cuentaId },
    }));
    const send = (key: string) => collect(new NextRequest(
      'https://example.test/api/mobile/v1/collections', {
        method: 'POST',
        headers: { 'Idempotency-Key': key },
        body: JSON.stringify({
          ventaId, id: cxcId, saldo: 100, monto: 100, cuentaId, tipoPagoId,
          medio: 'TRANSFERENCIA', referencia: key, fecha: date, confirmado: true,
        }),
      },
    ));
    const bankBalance = () => prisma.cuentaBancaria.findUniqueOrThrow({ where: { cuentaId } });
    const before = await bankBalance();
    const key = randomUUID();
    const competingKey = randomUUID();
    const [first, second] = await Promise.all([
      send(key),
      competitor === 'web'
        ? reconciliarVentaAction(pay(ventaId, 100, competingKey))
        : send(competingKey),
    ]);
    const secondSucceeded = second instanceof Response ? second.ok : second.success;
    expect(Number(first.ok) + Number(secondSucceeded)).toBe(1);

    if (first.ok) {
      expect(await (await send(key)).json()).toEqual(await first.json());
    } else if (second instanceof Response) {
      expect(await (await send(competingKey)).json()).toEqual(await second.json());
    }
    const debt = await prisma.cuentaPorCobrar.findUniqueOrThrow({ where: { id: cxcId } });
    expect(debt.montoPagado.toNumber()).toBe(100);
    expect(Number((await bankBalance()).saldo) - Number(before.saldo)).toBe(100);
    expect(await prisma.reconciliacionVenta.count({ where: { tenantId, ventaId } })).toBe(1);
  },
);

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
  return { ventaId: venta.ventaId, cxcId: cxc.id, facturaId: factura.idFactura };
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



describe('R18 conciliación de venta', () => {
  it('67 excluye pedidos y anuladas de pendientes web y móvil y no registra su cobro', async () => {
    const pedido = await prisma.venta.create({ data: { tenantId, puntoDeVentaId: pvId, clienteId, cantidad: 1, total: 500, estado: 'PEDIDO' } });
    const anulada = await prisma.venta.create({ data: { tenantId, puntoDeVentaId: pvId, clienteId, cantidad: 1, total: 500, estado: 'ANULADA' } });
    const entregada = await prisma.venta.create({ data: { tenantId, puntoDeVentaId: pvId, clienteId, cantidad: 1, total: 500, estado: 'ENTREGADA' } });
    const pending = await withTestTenant(tenantId, () => AccountingReconciliationService.listPendingSales({ tenantId }));
    expect(pending.ventas.map(v => v?.ventaId)).toContain(entregada.ventaId);
    expect(pending.ventas.map(v => v?.ventaId)).not.toContain(pedido.ventaId);
    expect(pending.ventas.map(v => v?.ventaId)).not.toContain(anulada.ventaId);
    const web = await getVentasPendientesAction({});
    expect(web.success).toBe(true);
    if (web.success) {
      expect(web.data?.ventas.map(v => v?.ventaId)).toContain(entregada.ventaId);
      expect(web.data?.ventas.map(v => v?.ventaId)).not.toContain(pedido.ventaId);
      expect(web.data?.ventas.map(v => v?.ventaId)).not.toContain(anulada.ventaId);
    }
  });

  it('67 rechaza pedidos y anuladas al ejecutar cobro', async () => {
    const pedido = await prisma.venta.create({ data: { tenantId, puntoDeVentaId: pvId, clienteId, cantidad: 1, total: 500, estado: 'PEDIDO' } });
    const anulada = await prisma.venta.create({ data: { tenantId, puntoDeVentaId: pvId, clienteId, cantidad: 1, total: 500, estado: 'ANULADA' } });
    const entregada = await prisma.venta.create({ data: { tenantId, puntoDeVentaId: pvId, clienteId, cantidad: 1, total: 500, estado: 'ENTREGADA' } });
    const before = (await prisma.cuentaBancaria.findUniqueOrThrow({ where: { cuentaId } })).saldo;
    for (const ventaId of [pedido.ventaId, anulada.ventaId]) {
      await expect(mobile(pay(ventaId, 100))).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
      expect(await prisma.reconciliacionVenta.count({ where: { tenantId, ventaId } })).toBe(0);
    }
    expect((await prisma.cuentaBancaria.findUniqueOrThrow({ where: { cuentaId } })).saldo).toBe(before);
    await expect(mobile(pay(entregada.ventaId, 100))).resolves.toBeDefined();
  });

  it('67 ruta legacy tampoco cobra un pedido', async () => {
    const pedido = await prisma.venta.create({ data: { tenantId, puntoDeVentaId: pvId, clienteId, cantidad: 1, total: 500, estado: 'PEDIDO' } });
    const result = await withTestTenant(tenantId, () => legacyPost(new NextRequest('http://localhost/api/contabilidad/reconciliacion/ventas', { method: 'POST', body: JSON.stringify(pay(pedido.ventaId, 100)) })));
    expect(result.status).toBe(400);
    expect(await prisma.reconciliacionVenta.count({ where: { tenantId, ventaId: pedido.ventaId } })).toBe(0);
  });

  it('68 servidor deniega gestionar a usuario con solo lectura', async () => {
    const { ventaId } = await sale();
    const readonly = { ...actor(), role: 'regularUser' as const, tenantRole: 'economico' as const, permissions: new Set(['financiero.contabilidad.acceder']) };
    vi.mocked(getCurrentUser).mockResolvedValueOnce(readonly);
    const result = await reconciliarVentaAction(pay(ventaId, 100));
    expect(result).toMatchObject({ success: false, error: { code: 'FORBIDDEN' } });
    await expect(withTestTenant(tenantId, () => AccountingReconciliationService.reconcileSale({ input: pay(ventaId, 100), user: readonly }))).rejects.toMatchObject({ code: 'FORBIDDEN' });
    for (const post of [mobilePost, legacyPost]) {
      vi.mocked(authenticateUser).mockResolvedValueOnce({ user: readonly });
      const response = await withTestTenant(tenantId, () => post(new NextRequest('http://localhost/api/contabilidad/reconciliacion/ventas', { method: 'POST', body: JSON.stringify(pay(ventaId, 100)) })));
      expect(response.status).toBe(403);
    }
    expect(await prisma.reconciliacionVenta.count({ where: { tenantId, ventaId } })).toBe(0);
  });

  it('69 factura pendiente hasta liquidación completa y anulada nunca revive', async () => {
    const { ventaId, cxcId, facturaId } = await sale(500);
    await mobile(pay(ventaId, 200));
    expect((await prisma.factura.findUniqueOrThrow({ where: { idFactura: facturaId } })).estado).toBe('PENDIENTE');
    expect((await prisma.cuentaPorCobrar.findUniqueOrThrow({ where: { id: cxcId } })).estado).toBe('PARCIAL');
    await mobile(pay(ventaId, 300));
    expect((await prisma.factura.findUniqueOrThrow({ where: { idFactura: facturaId } })).estado).toBe('PAGADA');
    expect((await prisma.cuentaPorCobrar.findUniqueOrThrow({ where: { id: cxcId } })).estado).toBe('PAGADA');
    const viaLegacy = await sale(500);
    const legacyPay = (monto: number) => withTestTenant(tenantId, () => legacyPost(new NextRequest(
      'http://localhost/api/contabilidad/reconciliacion/ventas', { method: 'POST', body: JSON.stringify(pay(viaLegacy.ventaId, monto)) },
    )));
    expect((await legacyPay(200)).status).toBe(201);
    expect((await prisma.factura.findUniqueOrThrow({ where: { idFactura: viaLegacy.facturaId } })).estado).toBe('PENDIENTE');
    expect((await legacyPay(300)).status).toBe(201);
    expect((await prisma.factura.findUniqueOrThrow({ where: { idFactura: viaLegacy.facturaId } })).estado).toBe('PAGADA');
    const otro = await sale(500);
    await prisma.factura.update({ where: { idFactura: otro.facturaId }, data: { estado: 'ANULADA' } });
    await expect(mobile(pay(otro.ventaId, 500))).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    expect(await prisma.reconciliacionVenta.count({ where: { tenantId, ventaId: otro.ventaId } })).toBe(0);
  });
});
