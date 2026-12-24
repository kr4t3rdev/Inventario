import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { prisma } from '@/lib/prisma';
import { withTestTenant } from '@/lib/db/tenant-context';
import type { AuthenticatedUser } from '@/lib/auth-middleware';
import { getCurrentUser } from '@/lib/server-actions/get-current-user';
import { assertDisposableDatabase, assertDisposableDatabaseIdentity } from '../../../../../scripts/ci/disposable-database.mjs';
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
});
