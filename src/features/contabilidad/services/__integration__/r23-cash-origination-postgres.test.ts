import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { prisma } from '@/lib/prisma';
import type { AuthenticatedUser } from '@/lib/auth-middleware';
import { withTestTenant } from '@/lib/db/tenant-context';
import { seedPlanContable, seedPlantillasGlobales } from '@/features/contabilidad-formal/services/seed-plan-contable';
import { recolectarCandidatos } from '@/features/contabilidad-formal/services/replay-source-collector';
import { AccountingCashOperationsMutationService as service } from '../accounting-cash-operations-mutation-service';
import { readBankCashMovements } from '../bank-cash-movements';
import { assertDisposableDatabase, assertDisposableDatabaseIdentity } from '../../../../../scripts/ci/disposable-database.mjs';

assertDisposableDatabase(process.env);
const suffix = randomUUID(), originalMode = process.env.CONTABILIDAD_FORMAL_MODE;
let tenantId = '', userId = '', clienteId = '', proveedorId = '', tipoPagoId = '';
const today = new Date();
const civil = (offset: number) => new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() + offset)).toISOString().slice(0, 10);
const actor = (): AuthenticatedUser => ({ userId, tenantId, name: suffix, email: `${suffix}@test.invalid`, role: 'admin', isActive: true, tenantRole: 'manager' });
const scoped = <T>(fn: () => Promise<T>) => withTestTenant(tenantId, fn);
const newAccount = async (moneda = 'CUP', saldo = 10000, tipoCuenta = 'CORRIENTE') => (await prisma.cuentaBancaria.create({
  data: { tenantId, nombreBanco: suffix, numeroCuenta: randomUUID(), tipoCuenta, moneda, saldo },
})).cuentaId;
const balance = async (cuentaId: string) => (await prisma.cuentaBancaria.findUniqueOrThrow({ where: { cuentaId } })).saldo;
const basic = { montoCapital: 100, moneda: 'CUP', tasaInteres: 10, tasaInteresMoratorio: 0, observaciones: 'R23 synthetic origination' };
const loan = (cuentaBancariaId: string, data: Partial<Parameters<typeof service.createCashLoan>[0]['input']> = {}) => scoped(() => service.createCashLoan({
  input: { ...basic, clienteId, cuentaBancariaId, ...data }, user: actor(), operationDate: today,
}));
const debt = (cuentaBancariaId: string, data: Partial<Parameters<typeof service.createCashDebt>[0]['input']> = {}) => scoped(() => service.createCashDebt({
  input: { ...basic, proveedorId, cuentaBancariaId, ...data }, user: actor(), operationDate: today,
}));
const snapshot = async (cuentaId: string) => ({
  saldo: await balance(cuentaId), loans: await prisma.prestamoCash.count({ where: { tenantId } }),
  debts: await prisma.deudaCash.count({ where: { tenantId } }),
  receivables: await prisma.cuentaPorCobrar.count({ where: { tenantId } }),
  payables: await prisma.cuentaPorPagar.count({ where: { tenantId } }),
  reconciliations: await prisma.reconciliacionVenta.count({ where: { tenantId } }),
  asientos: await prisma.asiento.count({ where: { tenantId } }),
});

beforeAll(async () => {
  const [identity] = await prisma.$queryRaw<Array<{ databaseName: string; roleName: string; serverPort: number }>>`
    SELECT current_database() AS "databaseName", current_user AS "roleName", inet_server_port() AS "serverPort"`;
  assertDisposableDatabaseIdentity(identity, process.env);
  process.env.CONTABILIDAD_FORMAL_MODE = 'enforce';
  tenantId = (await prisma.tenant.create({ data: { nombre: suffix, slug: `r23-origin-${suffix}` } })).tenantId;
  userId = (await prisma.user.create({ data: { name: suffix, email: actor().email, password: 'synthetic-only' } })).userId;
  clienteId = (await prisma.cliente.create({ data: { tenantId, nombre: suffix } })).clienteId;
  proveedorId = (await prisma.vendor.create({ data: { tenantId, nombre: suffix } })).vendorId;
  tipoPagoId = (await prisma.tipoPago.create({ data: { tenantId, nombre: 'Transferencia' } })).tipoId;
  await prisma.moneda.createMany({ data: ['CUP', 'USD', 'EUR'].map(codigo => ({ codigo, nombre: codigo, simbolo: codigo })), skipDuplicates: true });
  await prisma.tenantAccountingPolicy.create({ data: { tenantId, functionalCurrencyCode: 'CUP', updatedBy: userId } });
  await prisma.periodoContable.create({ data: { tenantId, tipo: 'MENSUAL', estado: 'ABIERTO',
    fechaInicio: new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1)),
    fechaFin: new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + 1, 0, 23, 59, 59, 999)) } });
  await prisma.$transaction(tx => seedPlanContable(tx as never, tenantId));
  await seedPlantillasGlobales(prisma as never);
  await prisma.tenantLicense.create({ data: { tenantId, activa: true, expiracion: new Date(Date.now() + 86_400_000), features: { 'contabilidad-formal': true } } });
});
afterAll(() => { if (originalMode == null) delete process.env.CONTABILIDAD_FORMAL_MODE; else process.env.CONTABILIDAD_FORMAL_MODE = originalMode; });

describe('R23: origination and terms in PostgreSQL QA', () => {
  it('#101 debita la moneda de la cuenta y conserva evidencia bancaria', async () => {
    const cuentaId = await newAccount();
    const created = await loan(cuentaId, { moneda: 'USD', tasaCambioAlCrear: 24 });
    expect(await balance(cuentaId)).toBe(7600);
    const rec = await prisma.reconciliacionVenta.findFirstOrThrow({ where: { tenantId, prestamoCashId: created.id, tipoReconciliacion: 'PRESTAMO_CASH_DESEMBOLSO' } });
    expect([rec.monto.toString(), rec.moneda, rec.montoConvertido?.toString(), rec.montoCuenta?.toString(), rec.monedaCuenta]).toEqual(['100', 'USD', '2400', '2400', 'CUP']);
    const movements = await readBankCashMovements(prisma, { tenantId, accountId: cuentaId, currency: 'CUP', from: new Date(today.getTime() - 1000), until: new Date(today.getTime() + 1000) });
    expect(movements.map(m => m.delta)).toEqual(['-2400']);
  });
  it.each([['CUP', 500], ['EUR', 10000]])('#101 rechaza %s sin saldo/conversión suficiente y sin mutación', async (moneda, saldo) => {
    const cuentaId = await newAccount(moneda, saldo), before = await snapshot(cuentaId);
    await expect(loan(cuentaId, { moneda: 'USD', tasaCambioAlCrear: 24 })).rejects.toThrow();
    expect(await snapshot(cuentaId)).toEqual(before);
  });
  it.each(['loan', 'debt'] as const)('#103 rechaza vencimiento anterior al otorgamiento (%s)', async kind => {
    const cuentaId = await newAccount(), before = await snapshot(cuentaId);
    await expect((kind === 'loan' ? loan : debt)(cuentaId, { fechaVencimiento: civil(-1) })).rejects.toThrow();
    expect(await snapshot(cuentaId)).toEqual(before);
  });
  it.each(['loan', 'debt'] as const)('#102 modifica contrato y submayor juntos antes de devengos (%s)', async kind => {
    const cuentaId = await newAccount();
    const created = await (kind === 'loan' ? loan : debt)(cuentaId, { fechaVencimiento: civil(1) });
    const update = kind === 'loan' ? service.updateCashLoan : service.updateCashDebt;
    const updated = await scoped(() => update({ input: { id: created.id, tasaInteres: 20, fechaVencimiento: civil(20) }, user: actor() }));
    expect(updated.tasaInteres?.toString()).toBe('20');
    expect(updated.ordinaryAnnualRate?.toString()).toBe('20');
    expect(updated.cashInterestMaturityDate?.toISOString().slice(0, 10)).toBe(civil(20));
    const subledger = kind === 'loan' ? await prisma.cuentaPorCobrar.findFirstOrThrow({ where: { tenantId, prestamoCash: { id: created.id } } }) : await prisma.cuentaPorPagar.findFirstOrThrow({ where: { tenantId, deudaCash: { id: created.id } } });
    expect(subledger.fechaVencimiento?.toISOString().slice(0, 10)).toBe(civil(20));
  });
  it.each(['loan', 'debt'] as const)('#102 términos inmutables tras una asignación real (%s)', async kind => {
    const cuentaId = await newAccount();
    const created = await (kind === 'loan' ? loan : debt)(cuentaId, { fechaVencimiento: civil(1) });
    const pay = kind === 'loan' ? service.registerCashLoanPayment : service.registerCashDebtPayment;
    await scoped(() => pay({ input: { id: created.id, monto: 20, cuentaId, tipoPagoId, moneda: 'CUP' }, user: actor(), clock: () => today }));
    const update = kind === 'loan' ? service.updateCashLoan : service.updateCashDebt;
    await expect(scoped(() => update({ input: { id: created.id, tasaInteres: 20 }, user: actor() }))).rejects.toThrow();
    const noted = await scoped(() => update({ input: { id: created.id, observaciones: 'Nota permitida' }, user: actor() }));
    expect(noted.observaciones).toBe('Nota permitida');
    expect(noted.ordinaryAnnualRate?.toString()).toBe('10');
  });
  it.each(['loan', 'debt'] as const)('#110 desembolso físico en caja se postea y reconstruye como caja (%s)', async kind => {
    const cuentaId = await newAccount('CUP', 1000, 'EFECTIVO');
    const created = await (kind === 'loan' ? loan : debt)(cuentaId);
    const entry = await prisma.asiento.findFirstOrThrow({ where: { tenantId, origenId: created.id, origenTipo: kind === 'loan' ? 'prestamo_cash' : 'deuda_cash' }, include: { lineas: { include: { cuenta: true } } } });
    const cashLine = entry.lineas.find(l => l.cuenta.codigo === '1.1.01');
    expect(cashLine?.[kind === 'loan' ? 'haber' : 'debe'].toString()).toBe('100');
    const candidate = (await scoped(() => recolectarCandidatos(tenantId))).find(c => c.origenId === created.id);
    expect(candidate?.causaOmision).toBeUndefined();
    expect(candidate?.evento.medioCobro).toBe('CAJA');
  });
});
