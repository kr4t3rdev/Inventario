import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { AuthenticatedUser } from '@/lib/auth-middleware';
import { prisma } from '@/lib/prisma';
import { seedPlanContable, seedPlantillasGlobales } from '@/features/contabilidad-formal/services/seed-plan-contable';
import { assertDisposableDatabase, assertDisposableDatabaseIdentity } from '../../../../scripts/ci/disposable-database.mjs';
import { withTestTenant } from '@/lib/db/tenant-context';
import { createCompraServicioAction, updateCompraServicioAction } from '../actions';
import { createVentaServicioAction } from '@/features/venta-servicios/actions';
import { createAnticipoAction, registrarMovimientoEfectivoAnticipoAction } from '@/features/contabilidad/actions-anticipos';

assertDisposableDatabase(process.env);
const auth = vi.hoisted(() => ({ user: null as AuthenticatedUser | null }));
vi.mock('@/lib/server-actions/get-current-user', () => ({ getCurrentUser: async () => auth.user }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
const suffix = randomUUID().replaceAll('-', '');
const tenantId = `r21_service_${suffix}`, userId = `r21_user_${suffix}`, monedaFX = `Q${suffix.toUpperCase()}`;
const previousMode = process.env.CONTABILIDAD_FORMAL_MODE;
let servicioId = '', proveedorId = '', clienteId = '', cupId = '', fxId = '', tipoPagoId = '';
const now = new Date();

function actor(): AuthenticatedUser {
  return {
    userId, name: suffix, email: `${userId}@test.local`, role: 'admin', isActive: true,
    tenantId, tenantRole: 'manager', planFeatures: { servicios: true, anticipos: true, 'cuentas-pagar': true, 'cuentas-cobrar': true },
    permissions: new Set(['compras.servicios.crear','ventas.servicios.crear','compras.servicios.editar']),
  };
}
async function funded(tipo: 'PAGO' | 'COBRO', monto: number, moneda = 'CUP') {
  const result = await createAnticipoAction({ tipo, monto, moneda, ...(tipo === 'PAGO' ? { proveedorId } : { clienteId }) });
  expect(result).toMatchObject({ success: true });
  if (!result.success) throw Error('fixture anticipo');
  const anticipoId = result.data!.anticipo.anticipoId;
  expect(await registrarMovimientoEfectivoAnticipoAction({ anticipoId, cuentaId: moneda === 'CUP' ? cupId : fxId, tipoPagoId, monto, idempotencyKey: randomUUID() })).toMatchObject({ success: true });
  return anticipoId;
}
const purchase = (anticipos: Array<{ anticipoId: string; montoAplicado: number }> = []) =>
  createCompraServicioAction({ servicioId, proveedorId, numeroFactura: randomUUID(), cantidad: 1, costoUnitario: 100, formaPago: anticipos.length ? 'ANTICIPO_PAGO' : 'PAGO_PARCIAL', estado: 'PENDIENTE', anticipos });
async function snapshot() {
  const [compras, ventas, cxc, recG, recS, movimientos, asientos, anticipos] = await Promise.all([
    prisma.compraServicio.count({ where: { tenantId } }), prisma.ventaServicios.count({ where: { tenantId } }),
    prisma.cuentaPorCobrar.count({ where: { tenantId } }), prisma.reconciliacionGasto.count({ where: { tenantId } }),
    prisma.reconciliacionServicio.count({ where: { tenantId } }), prisma.anticipoMovimiento.count({ where: { anticipo: { tenantId } } }),
    prisma.asiento.count({ where: { tenantId } }), prisma.anticipo.findMany({ where: { tenantId }, select: { anticipoId: true, saldoDisponible: true, estado: true }, orderBy: { anticipoId: 'asc' } }),
  ]);
  return { compras, ventas, cxc, recG, recS, movimientos, asientos, anticipos };
}

beforeAll(async () => {
  const [identity] = await prisma.$queryRaw<Array<{ databaseName: string; roleName: string; serverPort: number }>>`
    SELECT current_database() AS "databaseName", current_user AS "roleName", inet_server_port() AS "serverPort"
  `;
  assertDisposableDatabaseIdentity(identity, process.env);
  process.env.CONTABILIDAD_FORMAL_MODE = 'enforce';
  auth.user = actor();
  await prisma.tenant.create({ data: { tenantId, nombre: suffix, slug: suffix } });
  await prisma.user.create({ data: { userId, name: suffix, email: actor().email, password: 'synthetic-only' } });
  await prisma.moneda.upsert({ where: { codigo: 'CUP' }, create: { codigo: 'CUP', nombre: 'CUP', simbolo: 'CUP' }, update: {} });
  await prisma.moneda.create({ data: { codigo: monedaFX, nombre: monedaFX, simbolo: 'Q' } });
  await prisma.tasaCambio.create({ data: { monedaOrigenId: monedaFX, monedaDestino: 'CUP', tasa: 25, fechaVigencia: new Date(now.getTime() - 86400000) } });
  await withTestTenant(tenantId, async () => {
    await prisma.periodoContable.create({ data: { tenantId, tipo: 'MENSUAL', estado: 'ABIERTO', fechaInicio: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)), fechaFin: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0, 23, 59, 59, 999)) } });
    await prisma.tenantAccountingPolicy.create({ data: { tenantId, functionalCurrencyCode: 'CUP', updatedBy: userId } });
    await prisma.$transaction(tx => seedPlanContable(tx as never, tenantId));
    await seedPlantillasGlobales(prisma as never);
    await prisma.tenantLicense.create({ data: { tenantId, activa: true, expiracion: new Date(Date.now() + 86400000), features: { 'contabilidad-formal': true } } });
    servicioId = (await prisma.servicios.create({ data: { tenantId, nombre: suffix, descripcion: 'QA', precio: 500, costo: 100, moneda: 'CUP' } })).servicioId;
    proveedorId = (await prisma.vendor.create({ data: { tenantId, nombre: suffix } })).vendorId;
    clienteId = (await prisma.cliente.create({ data: { tenantId, nombre: suffix } })).clienteId;
    cupId = (await prisma.cuentaBancaria.create({ data: { tenantId, nombreBanco: suffix, numeroCuenta: suffix, tipoCuenta: 'CORRIENTE', moneda: 'CUP', saldo: 10000 } })).cuentaId;
    fxId = (await prisma.cuentaBancaria.create({ data: { tenantId, nombreBanco: suffix, numeroCuenta: suffix + 'fx', tipoCuenta: 'CORRIENTE', moneda: monedaFX, saldo: 10000 } })).cuentaId;
    tipoPagoId = (await prisma.tipoPago.create({ data: { tenantId, nombre: suffix, requiereCuenta: false } })).tipoId;
  });
});
// Ledger is intentionally immutable, isolated QA database will be discarded by coordinator.
afterAll(() => { if (previousMode === undefined) delete process.env.CONTABILIDAD_FORMAL_MODE; else process.env.CONTABILIDAD_FORMAL_MODE = previousMode; auth.user = null; });

describe('R21 #91–93 cobertura documental y devengo servicios', () => {
  it('91 rechaza sobrecobertura 101 y conserva saldo, documento, asientos y conciliación', async () => {
    const anticipoId = await funded('PAGO', 200);
    const before = await snapshot();
    const result = await purchase([{ anticipoId, montoAplicado: 101 }]);
    expect(result.success).toBe(false);
    expect(await snapshot()).toEqual(before);
  });
  it('91 rechaza suma de anticipos superior al total; acepta exactamente 100 y parcial 99', async () => {
    const a = await funded('PAGO', 100), b = await funded('PAGO', 100);
    const before = await snapshot();
    expect((await purchase([{ anticipoId: a, montoAplicado: 60 }, { anticipoId: b, montoAplicado: 41 }])).success).toBe(false);
    expect(await snapshot()).toEqual(before);
    const exact = await purchase([{ anticipoId: a, montoAplicado: 60 }, { anticipoId: b, montoAplicado: 40 }]);
    expect(exact).toMatchObject({ success: true, data: { compraServicio: { estado: 'PAGADA' } } });
    const c = await funded('PAGO', 100);
    expect(await purchase([{ anticipoId: c, montoAplicado: 99 }])).toMatchObject({ success: true, data: { compraServicio: { estado: 'PARCIAL' } } });
  });
  it('91 FX documental: 5 × 25 excede 100, 4 × 25 liquida exactamente', async () => {
    const anticipoId = await funded('PAGO', 10, monedaFX);
    const before = await snapshot();
    expect((await purchase([{ anticipoId, montoAplicado: 5 }])).success).toBe(false);
    expect(await snapshot()).toEqual(before);
    expect(await purchase([{ anticipoId, montoAplicado: 4 }])).toMatchObject({ success: true, data: { compraServicio: { estado: 'PAGADA' } } });
  });
  it('92 10 moneda extranjera × 25 = 250 de cobertura y CxC de 250, no 490', async () => {
    const anticipoId = await funded('COBRO', 20, monedaFX);
    const result = await createVentaServicioAction({ servicioId, clienteId, cantidad: 1, condicionPago: 'CREDITO', anticipos: [{ anticipoId, montoAplicado: 10 }] });
    expect(result).toMatchObject({ success: true });
    const venta = await prisma.ventaServicios.findFirstOrThrow({ where: { tenantId, clienteId }, orderBy: { createdAt: 'desc' } });
    const deuda = await prisma.cuentaPorCobrar.findUniqueOrThrow({ where: { ventaServicioId: venta.ventaServicioId } });
    const rec = await prisma.reconciliacionServicio.findFirstOrThrow({ where: { tenantId, ventaServicioId: venta.ventaServicioId } });
    expect(Number(rec.montoConvertido)).toBe(250);
    expect(Number(deuda.montoDeuda)).toBe(250);
  });
  it('92 límite de crédito exacto evalúa 250 y no nominal 490', async () => {
    const previous = clienteId;
    clienteId = (await prisma.cliente.create({ data: { tenantId, nombre: suffix + 'limited', limiteCredito: 250 } })).clienteId;
    try {
      const anticipoId = await funded('COBRO', 10, monedaFX);
      auth.user = { ...actor(), role: 'regularUser' };
      const result = await createVentaServicioAction({ servicioId, clienteId, cantidad: 1, condicionPago: 'CREDITO', anticipos: [{ anticipoId, montoAplicado: 10 }] });
      expect(result).toMatchObject({ success: true });
      const deuda = await prisma.cuentaPorCobrar.findFirstOrThrow({ where: { tenantId, clienteId } });
      expect(Number(deuda.montoDeuda)).toBe(250);
    } finally { clienteId = previous; auth.user = actor(); }
  });
  it('92 anticipos mixtos con cobertura exacta no generan CxC y exceso revierte', async () => {
    const a = await funded('COBRO', 25, monedaFX);
    const b = await funded('COBRO', 250);
    const before = await snapshot();
    const over = await createVentaServicioAction({ servicioId, clienteId, cantidad: 1, condicionPago: 'CREDITO', anticipos: [{ anticipoId: a, montoAplicado: 21 }] });
    expect(over.success).toBe(false);
    expect(await snapshot()).toEqual(before);
    const exact = await createVentaServicioAction({ servicioId, clienteId, cantidad: 1, condicionPago: 'CREDITO', anticipos: [{ anticipoId: a, montoAplicado: 10 }, { anticipoId: b, montoAplicado: 250 }] });
    expect(exact.success).toBe(true);
    expect(await prisma.cuentaPorCobrar.count({ where: { tenantId } })).toBe(before.cxc);
  });
  it('93 reconocimiento contabilizado no cambia importe ni fecha; descripción sí', async () => {
    const created = await purchase();
    expect(created.success).toBe(true);
    if (!created.success) throw Error('fixture servicio');
    const compraServicioId = created.data!.compraServicio.compraServicioId;
    const before = await prisma.asiento.findUniqueOrThrow({ where: { tenantId_origenTipo_origenId: { tenantId, origenTipo: 'compra_servicio', origenId: compraServicioId } }, include: { lineas: true } });
    expect(before.estado).toBe('CONTABILIZADO');
    expect(before.lineas.reduce((sum, l) => sum + Number(l.debe), 0)).toBe(100);
    expect((await updateCompraServicioAction({ compraServicioId, costoUnitario: 120 })).success).toBe(false);
    expect((await updateCompraServicioAction({ compraServicioId, fechaServicio: new Date(now.getTime() - 1000).toISOString() })).success).toBe(false);
    expect(await updateCompraServicioAction({ compraServicioId, descripcion: 'Nota corregida' })).toMatchObject({ success: true });
    expect(await prisma.compraServicio.findUniqueOrThrow({ where: { compraServicioId } })).toMatchObject({ total: 100, descripcion: 'Nota corregida' });
    expect(await prisma.asiento.findUniqueOrThrow({ where: { asientoId: before.asientoId }, include: { lineas: true } })).toEqual(before);
  });
});
