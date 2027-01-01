import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { Prisma } from '@/generated/prisma/client';
import { prisma } from '@/lib/prisma';
import { withTestTenant } from '@/lib/db/tenant-context';
import type { AuthenticatedUser } from '@/lib/auth-middleware';
import { seedPlanContable, seedPlantillasGlobales } from '@/features/contabilidad-formal/services/seed-plan-contable';
import { recolectarCandidatos } from '@/features/contabilidad-formal/services/replay-source-collector';
import { assertDisposableDatabase, assertDisposableDatabaseIdentity } from '../../../../../scripts/ci/disposable-database.mjs';
import { AccountingCashOperationsMutationService as writer } from '../accounting-cash-operations-mutation-service';

assertDisposableDatabase(process.env);
vi.mock('@/lib/services/audit-log-service', () => ({ AuditLogService: { logStrict: vi.fn(async () => null) } }));
const suffix = randomUUID().replaceAll('-', ''), tenantId = 'r23_fx_' + suffix, userId = 'r23_user_' + suffix;
let clientId = '', vendorId = '', cupId = '', usdId = '', paymentTypeId = '';
const originalMode = process.env.CONTABILIDAD_FORMAL_MODE;
const now = new Date();
const previousDay = (date: Date) => new Date(date.getTime() - 86400000);
function fixturePeriods(date: Date) {
  const starts = [previousDay(date), date].map(day => Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), 1));
  return [...new Set(starts)].map(start => {
    const fechaInicio = new Date(start);
    const fechaFin = new Date(Date.UTC(fechaInicio.getUTCFullYear(), fechaInicio.getUTCMonth() + 1, 0, 23, 59, 59, 999));
    return { fechaInicio, fechaFin };
  });
}
const user: AuthenticatedUser = { userId, name: suffix, email: userId + '@test.local', role: 'admin', isActive: true, tenantId, tenantRole: 'manager', planFeatures: { 'prestamos-cash': true, 'deudas-cash': true, contabilidad: true } };
const scoped = <T>(fn: () => Promise<T>) => withTestTenant(tenantId, fn);
type Kind = 'loan' | 'debt';

const create = (kind: Kind, moneda = 'CUP', note?: string, rate = 0, operationDate = now) => {
  const common = { montoCapital: 100, moneda, tasaInteres: rate, tasaInteresMoratorio: 0, cuentaBancariaId: moneda === 'CUP' ? cupId : usdId, observaciones: note, idempotencyKey: randomUUID() };
  return scoped(async () => kind === 'loan' ? writer.createCashLoan({ user, operationDate, input: { ...common, clienteId: clientId, tasaCambioAlCrear: moneda === 'USD' ? 24 : undefined } }) : writer.createCashDebt({ user, operationDate, input: { ...common, proveedorId: vendorId, tasaCambio: moneda === 'USD' ? 24 : undefined } }));
};
const register = (kind: Kind, id: string, rate: number, monto = 100, idempotencyKey = randomUUID()) => {
  const input = { id, monto, cuentaId: usdId, tipoPagoId: paymentTypeId, moneda: 'USD', tasaCambio: rate, idempotencyKey };
  return scoped(async () => kind === 'loan' ? writer.registerCashLoanPayment({ user, input, clock: () => now }) : writer.registerCashDebtPayment({ user, input, clock: () => now }));
};
async function obligation(kind: Kind, id: string) {
  if (kind === 'loan') {
    const row = await prisma.prestamoCash.findUniqueOrThrow({ where: { id }, include: { cuentaPorCobrar: true } });
    return { estado: row.estado, principal: Number(row.cashInterestPrincipalRemaining), original: Number(row.cuentaPorCobrar.montoDeuda) - Number(row.cuentaPorCobrar.montoPagado), functional: Number(row.cuentaPorCobrar.montoDeudaFuncional) - Number(row.cuentaPorCobrar.montoPagadoFuncional) };
  }
  const row = await prisma.deudaCash.findUniqueOrThrow({ where: { id }, include: { cuentaPorPagar: true } });
  return { estado: row.estado, principal: Number(row.cashInterestPrincipalRemaining), original: Number(row.cuentaPorPagar.montoDeuda) - Number(row.cuentaPorPagar.montoPagado), functional: Number(row.cuentaPorPagar.montoDeudaFuncional) - Number(row.cuentaPorPagar.montoPagadoFuncional) };
}

beforeAll(async () => {
  const [identity] = await prisma.$queryRaw<Array<{ databaseName: string; roleName: string; serverPort: number }>>`SELECT current_database() AS "databaseName", current_user AS "roleName", inet_server_port() AS "serverPort"`;
  assertDisposableDatabaseIdentity(identity, process.env);
  process.env.CONTABILIDAD_FORMAL_MODE = 'enforce';
  await prisma.tenant.create({ data: { tenantId, nombre: suffix, slug: suffix } });
  await prisma.user.create({ data: { userId, name: suffix, email: user.email, password: 'synthetic-only' } });
  await prisma.moneda.createMany({ data: [{ codigo: 'CUP', nombre: 'CUP', simbolo: 'CUP' }, { codigo: 'USD', nombre: 'USD', simbolo: 'USD' }], skipDuplicates: true });
  await scoped(async () => {
    for (const periodo of fixturePeriods(now)) {
      await prisma.periodoContable.create({ data: { tenantId, tipo: 'MENSUAL', estado: 'ABIERTO', ...periodo } });
    }
    await prisma.tenantAccountingPolicy.create({ data: { tenantId, functionalCurrencyCode: 'CUP', updatedBy: userId } });
    await prisma.$transaction(tx => seedPlanContable(tx as never, tenantId));
    await seedPlantillasGlobales(prisma as never);
    await prisma.tenantLicense.create({ data: { tenantId, activa: true, expiracion: new Date(Date.now() + 86400000), features: { 'contabilidad-formal': true } } });
    clientId = (await prisma.cliente.create({ data: { tenantId, nombre: suffix } })).clienteId;
    vendorId = (await prisma.vendor.create({ data: { tenantId, nombre: suffix } })).vendorId;
    cupId = (await prisma.cuentaBancaria.create({ data: { tenantId, nombreBanco: suffix, numeroCuenta: suffix, tipoCuenta: 'CORRIENTE', moneda: 'CUP', saldo: 10000 } })).cuentaId;
    usdId = (await prisma.cuentaBancaria.create({ data: { tenantId, nombreBanco: suffix, numeroCuenta: suffix + 'usd', tipoCuenta: 'CORRIENTE', moneda: 'USD', saldo: 10000 } })).cuentaId;
    paymentTypeId = (await prisma.tipoPago.create({ data: { tenantId, nombre: "Transferencia", requiereCuenta: true, isActive: true } })).tipoId;
  });
});
afterAll(() => { if (originalMode === undefined) delete process.env.CONTABILIDAD_FORMAL_MODE; else process.env.CONTABILIDAD_FORMAL_MODE = originalMode; });

describe('R23 cash replay and FX', () => {
  it('prepares both calendar months at the UTC year boundary without duplicates within a month', () => {
    expect(fixturePeriods(new Date('2027-01-01T00:00:00.000Z'))).toEqual([
      { fechaInicio: new Date('2026-12-01T00:00:00.000Z'), fechaFin: new Date('2026-12-31T23:59:59.999Z') },
      { fechaInicio: new Date('2027-01-01T00:00:00.000Z'), fechaFin: new Date('2027-01-31T23:59:59.999Z') },
    ]);
    expect(fixturePeriods(new Date('2027-01-02T00:00:00.000Z'))).toHaveLength(1);
  });
  it.each(['loan','debt'] as const)('104 %s liquida a tasas distintas sin residuo y con asiento verificable', async kind => {
    const created = await create(kind, 'USD');
    const before = await obligation(kind, created.id);
    expect(before).toMatchObject({ original: 100, functional: 2400 });
    const key = randomUUID();
    const first = await register(kind, created.id, 20, 40, key);
    expect(await register(kind, created.id, 20, 40, key)).toMatchObject({ reconciliacionId: first.reconciliacionId });
    expect(await obligation(kind, created.id)).toMatchObject({ original: 60, functional: 1440 });
    const second = await register(kind, created.id, 30, 60);
    expect(await obligation(kind, created.id)).toMatchObject({ original: 0, functional: 0, estado: 'PAGADO' });
    for (const [payment, carrying, cash, difference] of [[first, 960, 800, -160], [second, 1440, 1800, 360]] as const) {
      const asiento = await prisma.asiento.findFirstOrThrow({ where: { tenantId, origenId: payment.reconciliacionId }, include: { lineas: { include: { cuenta: true } } } });
      const amount = (code: string) => asiento.lineas.find(l => l.cuenta.codigo === code);
      expect(Number(amount(kind === 'loan' ? '1.2.02' : '2.1.02')?.[kind === 'loan' ? 'haber' : 'debe'])).toBe(carrying);
      expect(Number(amount('1.1.02')?.[kind === 'loan' ? 'debe' : 'haber'])).toBe(cash);
      const gain = kind === 'loan' ? difference > 0 : difference < 0;
      expect(Number(amount(gain ? '4.5' : '6.5')?.[gain ? 'haber' : 'debe'])).toBe(Math.abs(difference));
      expect(asiento.lineas.reduce((sum,l) => sum + Number(l.debe) - Number(l.haber), 0)).toBe(0);
      expect(await prisma.asiento.count({ where: { tenantId, origenId: payment.reconciliacionId } })).toBe(1);
      const candidates = await scoped(() => recolectarCandidatos(tenantId));
      const candidate = candidates.find(row => row.origenId === payment.reconciliacionId);
      expect(candidate?.causaOmision).toBeUndefined();
      expect(Number(candidate?.evento.auxiliares?.diferenciaFx)).toBe(kind === 'loan' ? difference : -difference);
    }
  });
  it.each(['loan','debt'] as const)('104 %s separa interés funcional del capital histórico', async kind => {
    const yesterday = previousDay(now);
    const created = await create(kind, 'USD', undefined, 365, yesterday);
    const payment = await register(kind, created.id, 20, 101);
    expect(await obligation(kind, created.id)).toMatchObject({ original: 0, functional: 0, estado: 'PAGADO' });
    const asiento = await prisma.asiento.findFirstOrThrow({ where: { tenantId, origenId: payment.reconciliacionId }, include: { lineas: { include: { cuenta: true } } } });
    const amount = (code: string) => asiento.lineas.find(l => l.cuenta.codigo === code);
    expect(Number(amount(kind === 'loan' ? '4.4' : '6.3')?.[kind === 'loan' ? 'haber' : 'debe'])).toBe(20);
    expect(Number(amount(kind === 'loan' ? '1.2.02' : '2.1.02')?.[kind === 'loan' ? 'haber' : 'debe'])).toBe(2400);
    expect(Number(amount(kind === 'loan' ? '6.5' : '4.5')?.[kind === 'loan' ? 'debe' : 'haber'])).toBe(400);
  });
  it.each(['loan','debt'] as const)('104 %s falla cerrado sin evidencia originaria y no altera caja', async kind => {
    const created = await create(kind, 'USD');
    if ('cuentaPorCobrarId' in created) await prisma.cuentaPorCobrar.update({ where: { id: created.cuentaPorCobrarId }, data: { fxEvidenceFingerprint: null } });
    else await prisma.cuentaPorPagar.update({ where: { cuentaPorPagarId: created.cuentaPorPagarId }, data: { fxEvidenceFingerprint: null } });
    const before = await obligation(kind, created.id);
    const balance = (await prisma.cuentaBancaria.findUniqueOrThrow({ where: { cuentaId: usdId } })).saldo;
    await expect(register(kind, created.id, 20)).rejects.toMatchObject({ code: 'FX_EVIDENCE_REQUIRED' });
    expect(await obligation(kind, created.id)).toEqual(before);
    expect((await prisma.cuentaBancaria.findUniqueOrThrow({ where: { cuentaId: usdId } })).saldo).toBe(balance);
  });
  it.each(['loan','debt'] as const)('104 %s preserva saldo exacto aun sin mayor formal y evidencia de replay', async kind => {
    const created = await create(kind, 'USD');
    process.env.CONTABILIDAD_FORMAL_MODE = 'off';
    try {
      const first = await register(kind, created.id, 20, 0.0123);
      const second = await register(kind, created.id, 30, 99.9877);
      expect(await obligation(kind, created.id)).toMatchObject({ original: 0, functional: 0, estado: 'PAGADO' });
      for (const [payment, value] of [[first, '0.0492'], [second, '599.9262']] as const) {
        expect(await prisma.asiento.count({ where: { tenantId, origenId: payment.reconciliacionId } })).toBe(0);
        const candidate = (await scoped(() => recolectarCandidatos(tenantId))).find(row => row.origenId === payment.reconciliacionId);
        expect(candidate?.causaOmision).toBeUndefined();
        expect(new Prisma.Decimal(candidate?.evento.auxiliares?.diferenciaFx as string).abs().toFixed(4)).toBe(value);
      }
    } finally { process.env.CONTABILIDAD_FORMAL_MODE = 'enforce'; }
  });
  it.each(['loan','debt'] as const)('104 %s no altera caja ni auxiliar si falta la cuenta FX formal', async kind => {
    const created = await create(kind, 'USD');
    const rol = kind === 'loan' ? 'DIFERENCIA_CAMBIARIA_GASTO' : 'DIFERENCIA_CAMBIARIA_INGRESO';
    const role = await prisma.cuentaRolTenant.findUniqueOrThrow({ where: { tenantId_rol: { tenantId, rol } } });
    await prisma.cuentaContable.update({ where: { cuentaContableId: role.cuentaId }, data: { activa: false } });
    try {
      const before = await obligation(kind, created.id);
      const balance = (await prisma.cuentaBancaria.findUniqueOrThrow({ where: { cuentaId: usdId } })).saldo;
      const count = await prisma.reconciliacionVenta.count({ where: { tenantId } });
      await expect(register(kind, created.id, 20)).rejects.toMatchObject({ code: 'CUENTA_NO_MOVIDA' });
      expect(await obligation(kind, created.id)).toEqual(before);
      expect((await prisma.cuentaBancaria.findUniqueOrThrow({ where: { cuentaId: usdId } })).saldo).toBe(balance);
      expect(await prisma.reconciliacionVenta.count({ where: { tenantId } })).toBe(count);
    } finally { await prisma.cuentaContable.update({ where: { cuentaContableId: role.cuentaId }, data: { activa: true } }); }
  });
  it.each(['loan','debt'] as const)('105 %s reproduce descripción de nuevos desembolsos sin notas o con texto histórico literal', async kind => {
    const defaultOld = kind === 'loan' ? 'Desembolso de préstamo cash para cliente ' + clientId : 'Desembolso de deuda cash para proveedor ' + vendorId;
    for (const note of [undefined, 'Nota específica QA', defaultOld]) {
      const created = await create(kind, 'CUP', note);
      const origenTipo = kind === 'loan' ? 'prestamo_cash' : 'deuda_cash';
      const original = await prisma.asiento.findFirstOrThrow({ where: { tenantId, origenTipo, origenId: created.id } });
      const rows = await scoped(() => recolectarCandidatos(tenantId));
      const candidate = rows.find(row => row.origenTipo === origenTipo && row.origenId === created.id);
      expect(candidate?.causaOmision).toBeUndefined();
      expect(candidate?.evento.descripcion).toBe(original.descripcion);
      expect(Number(candidate?.evento.montoFuncional)).toBe(100);
    }
  });
});
