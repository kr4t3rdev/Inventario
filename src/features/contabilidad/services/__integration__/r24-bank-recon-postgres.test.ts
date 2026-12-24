import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { prisma } from '@/lib/prisma';
import { withTestTenant } from '@/lib/db/tenant-context';
import type { AuthenticatedUser } from '@/lib/auth-middleware';
import { getCurrentUser } from '@/lib/server-actions/get-current-user';
import { assertDisposableDatabase, assertDisposableDatabaseIdentity } from '../../../../../scripts/ci/disposable-database.mjs';
import { acquireAccountingTenantLock } from '../accounting-tenant-lock-service';
import { AccountingOperationsMutationService as writer } from '../accounting-operations-mutation-service';

assertDisposableDatabase(process.env);
vi.mock('@/lib/server-actions/get-current-user');
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
let tenantId = '', userId = '';
const now = new Date();
const date = new Date('2025-01-15T12:00:00.000Z');
const env = ['CONTABILIDAD_FORMAL_MODE', 'PERIODO_GUARD_ENABLED', 'PERIODO_CONTABLE_MODE'] as const;
const previous = Object.fromEntries(env.map(key => [key, process.env[key]]));
const actor = (override: Partial<AuthenticatedUser> = {}): AuthenticatedUser => ({
  tenantId, userId, name: 'R24 Fixture', email: userId + '@test.invalid', role: 'admin', tenantRole: 'manager',
  isActive: true, planFeatures: { 'contabilidad': true, 'ajustes-bancarios': true, 'inyeccion-capital': true },
  permissions: new Set(['financiero.bancos.gestionar', 'financiero.capital-inyecciones.gestionar']), ...override,
});
const scoped = <T>(fn: () => Promise<T>) => withTestTenant(tenantId, fn);
const bank = async (moneda = 'CUP', saldo = 100, tipoCuenta = 'CORRIENTE', cuentaContableInicialId?: string) =>
  (await prisma.cuentaBancaria.create({ data: { tenantId, nombreBanco: 'Fixture', numeroCuenta: randomUUID(),
    tipoCuenta, moneda, saldo, cuentaContableInicialId } })).cuentaId;
const balance = async (cuentaId: string) => (await prisma.cuentaBancaria.findUniqueOrThrow({ where: { cuentaId } })).saldo;
const adjustment = (cuentaId: string, input: Record<string, unknown> = {}, user = actor()) =>
  scoped(() => writer.createBankAdjustment({ user, input: { cuentaId, tipo: 'ingreso', monto: 30, moneda: 'CUP',
    descripcion: 'Ajuste R24', motivo: 'QA isolated', fechaOperacion: date, idempotencyKey: randomUUID(), ...input } as never }));
const capital = (cuentaId: string, input: Record<string, unknown> = {}, user = actor()) =>
  scoped(() => writer.createCapitalInjection({ user, input: { cuentaId, moneda: 'CUP', montoRecibido: 30, tipo: 'CAPITAL_SOCIAL',
    socio: 'QA', fechaOperacion: date, idempotencyKey: randomUUID(), ...input } as never }));
const debt = async (cuentaId: string, moneda = 'CUP') => (await prisma.inyeccionCapital.create({ data: {
  tenantId, cuentaId, moneda, montoRecibido: 100, tipo: 'DEUDA_EXTERNA', entidadPrestamista: 'QA',
  montoTotalDeuda: 100, saldoPendiente: 100, estado: 'ACTIVA',
} })).id;
const pay = (inyeccionId: string, cuentaBancariaId: string, input: Record<string, unknown> = {}) =>
  scoped(() => writer.registerCapitalPayment({ user: actor(), input: { inyeccionId, cuentaBancariaId, monto: 30,
    tipoPagoId: 'QA', idempotencyKey: randomUUID(), ...input } as never }));
const readDebt = (id: string) => prisma.inyeccionCapital.findUniqueOrThrow({ where: { id } });
const period = (estado: 'ABIERTO' | 'CERRADO', at = date) => prisma.periodoContable.create({ data: {
  tenantId, tipo: 'MENSUAL', estado, fechaInicio: new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), 1)),
  fechaFin: new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth() + 1, 1) - 1),
} });
async function waitBlocked(pid: number) {
  for (let attempt = 0; attempt < 120; attempt++) {
    const [{ n }] = await prisma.$queryRaw<Array<{ n: bigint }>>`
      SELECT count(*) AS n FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND ${pid}::int = ANY(pg_blocking_pids(pid))
    `;
    if (Number(n) > 0) return;
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  throw new Error('No se alcanzó barrera PostgreSQL');
}
beforeEach(async () => {
  process.env.CONTABILIDAD_FORMAL_MODE = 'off';
  process.env.PERIODO_GUARD_ENABLED = 'true';
  process.env.PERIODO_CONTABLE_MODE = 'enforce';
  const [identity] = await prisma.$queryRaw<Array<{ databaseName: string; roleName: string; serverPort: number }>>`
    SELECT current_database() AS "databaseName", current_user AS "roleName", inet_server_port() AS "serverPort"`;
  assertDisposableDatabaseIdentity(identity, process.env);
  const prefix = 'r24-bank-recon-' + randomUUID();
  tenantId = (await prisma.tenant.create({ data: { nombre: prefix, slug: prefix } })).tenantId;
  userId = (await prisma.user.create({ data: { name: prefix, email: prefix + '@test.invalid', password: 'synthetic-fixture' } })).userId;
  await prisma.moneda.createMany({ data: [{ codigo: 'CUP', nombre: 'CUP', simbolo: 'CUP' }, { codigo: 'USD', nombre: 'USD', simbolo: 'USD' }], skipDuplicates: true });
  await prisma.tenantAccountingPolicy.create({ data: { tenantId, functionalCurrencyCode: 'CUP', updatedBy: userId } });
  vi.mocked(getCurrentUser).mockImplementation(async () => actor());
});
afterEach(() => {
  for (const key of env) {
    if (previous[key] === undefined) delete process.env[key];
    else process.env[key] = previous[key];
  }
});

describe('R24 ajustes y capital PostgreSQL', () => {
  it.each(['adjustment', 'capital', 'payment'] as const)('117 bloquea %s en período cerrado aun sin motor formal', async kind => {
    await period('CERRADO', kind === 'payment' ? now : date);
    const accountId = await bank();
    const id = kind === 'payment' ? await debt(accountId) : '';
    const operation = kind === 'adjustment' ? adjustment(accountId) : kind === 'capital' ? capital(accountId) : pay(id, accountId);
    await expect(operation).rejects.toMatchObject({ code: expect.stringMatching(/^PERIODO/) });
    expect(await balance(accountId)).toBe(100);
    expect(await prisma.ajusteBancario.count({ where: { tenantId } })).toBe(0);
    expect(await prisma.pagoDeuda.count({ where: { tenantId } })).toBe(0);
    expect(await prisma.inyeccionCapital.count({ where: { tenantId } })).toBe(kind === 'payment' ? 1 : 0);
  });
  it('117 cierre concurrente gana contra ajuste con lock común', async () => {
    const p = await period('ABIERTO');
    const id = await bank();
    let pending: Promise<unknown> | undefined;
    await prisma.$transaction(async tx => {
      await acquireAccountingTenantLock(tx, tenantId);
      const [{ pid }] = await tx.$queryRaw<Array<{pid:number}>>`SELECT pg_backend_pid() AS pid`;
      pending = adjustment(id).then(() => null, error => error);
      await waitBlocked(pid);
      await tx.periodoContable.update({ where: { periodoId: p.periodoId }, data: { estado: 'CERRADO' } });
    }, { timeout: 12000 });
    expect(await pending).toMatchObject({ code: expect.stringMatching(/^PERIODO/) });
    expect(await balance(id)).toBe(100);
    expect(await prisma.ajusteBancario.count({ where: { tenantId } })).toBe(0);
  }, 15000);
  it.each([
    { planFeatures: { 'ajustes-bancarios': true }, permissions: new Set<string>() },
    { planFeatures: {}, permissions: new Set(['financiero.bancos.gestionar']) },
  ])('118 requiere simultáneamente feature y permiso antes de escribir', async grants => {
    await period('ABIERTO');
    const id = await bank();
    await expect(adjustment(id, {}, actor({ role: 'regularUser', ...grants }))).rejects.toMatchObject({ code: expect.stringMatching(/FORBIDDEN|FEATURE_NOT_AVAILABLE/) });
    expect(await balance(id)).toBe(100);
  });
  it('120 no descuenta saldo CUP contra deuda USD sin tasa ni evidencia', async () => {
    await period('ABIERTO', now);
    const accountId = await bank('CUP', 5000), debtId = await debt(accountId, 'USD');
    await expect(pay(debtId, accountId, { monto: 100 })).rejects.toMatchObject({ code: expect.stringMatching(/CURRENCY|VALIDATION/) });
    expect(await balance(accountId)).toBe(5000);
    expect(Number((await readDebt(debtId)).saldoPendiente)).toBe(100);
  });
  it('121 retry concurrente de cuota no duplica ni permite cambiar importe', async () => {
    await period('ABIERTO', now);
    const accountId = await bank('CUP', 200), debtId = await debt(accountId);
    const key = randomUUID();
    const [first, replay] = await Promise.all([pay(debtId, accountId, { idempotencyKey: key }), pay(debtId, accountId, { idempotencyKey: key })]);
    expect(replay.id).toBe(first.id);
    expect(await balance(accountId)).toBe(170);
    expect(Number((await readDebt(debtId)).saldoPendiente)).toBe(70);
    expect(await prisma.pagoDeuda.count({ where: { tenantId } })).toBe(1);
    await expect(pay(debtId, accountId, { idempotencyKey: key, monto: 31 })).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
  });
  it('123 egreso negativo exige confirmación sobre saldo real, sin modificar antes', async () => {
    await period('ABIERTO');
    const id = await bank('CUP', 15);
    await expect(adjustment(id, { tipo: 'egreso', monto: 20 })).rejects.toMatchObject({ code: 'CONFIRMACION_SALDO_NEGATIVO_REQUERIDA' });
    expect(await balance(id)).toBe(15);
    const result = await adjustment(id, { tipo: 'egreso', monto: 20, confirmarSaldoNegativo: true });
    expect(result.saldoNuevo).toBe(-5);
    expect(await balance(id)).toBe(-5);
  });
});
