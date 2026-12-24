import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { assertDisposableDatabase, assertDisposableDatabaseIdentity } from '../../../../scripts/ci/disposable-database.mjs';
import { Prisma } from '@/generated/prisma/client';
import type { AuthenticatedUser } from '@/lib/auth-middleware';

assertDisposableDatabase(process.env);
vi.mock('@/lib/services/audit-log-service', () => ({ AuditLogService: { log: vi.fn().mockResolvedValue(undefined) } }));
import { prisma } from '@/lib/prisma';
import { AccountingOperationsMutationService } from '@/features/contabilidad/services/accounting-operations-mutation-service';

describe('R24 #111/112/114/115 transferencias bancarias — PostgreSQL', () => {
  const suffix = crypto.randomUUID();
  const oldGuard = process.env.PERIODO_GUARD_ENABLED;
  let tenantId = '', otherTenantId = '';
  function user(owner = tenantId, feature = true, manage = true): AuthenticatedUser {
    return { userId: 'integration-test', tenantId: owner, name: 'Prueba', email: 'prueba@example.test',
      role: 'regularUser', isActive: true, tenantRole: 'manager', planFeatures: { 'transferencias-bancarias': feature },
      permissions: new Set(manage ? ['financiero.bancos.gestionar'] : []) };
  }
  async function accounts(currency = 'CUP', destinationCurrency = currency, owner = tenantId) {
    const make = (moneda: string, saldo: number) => prisma.cuentaBancaria.create({ data: {
      tenantId: owner, numeroCuenta: crypto.randomUUID(), nombreBanco: 'Prueba', tipoCuenta: 'CORRIENTE', moneda, saldo,
    } });
    const [origin, dest] = await Promise.all([make(currency, 100), make(destinationCurrency, 0)]);
    return { a: origin.cuentaId, b: dest.cuentaId };
  }
  const request = (p: { a: string; b: string }, extra: Record<string, unknown> = {}) => ({
    cuentaOrigenId: p.a, cuentaDestinoId: p.b, montoOrigen: 30, motivo: 'R24', idempotencyKey: crypto.randomUUID(), ...extra,
  });
  const create = (input: object, actor = user()) => AccountingOperationsMutationService.createBankTransfer({ input: input as never, user: actor });
  async function balances(p: { a: string; b: string }) {
    const rows = await prisma.cuentaBancaria.findMany({ where: { cuentaId: { in: [p.a, p.b] } } });
    return [rows.find(x => x.cuentaId === p.a)?.saldo, rows.find(x => x.cuentaId === p.b)?.saldo];
  }
  const count = (p: { a: string; b: string }) => prisma.transferenciaBancaria.count({ where: { cuentaOrigenId: p.a } });
  beforeAll(async () => {
    const [identity] = await prisma.$queryRaw<Array<{ databaseName: string; roleName: string; serverPort: number }>>`
      SELECT current_database() AS "databaseName", current_user AS "roleName", inet_server_port() AS "serverPort"`;
    assertDisposableDatabaseIdentity(identity, process.env);
    tenantId = (await prisma.tenant.create({ data: { nombre: suffix, slug: suffix } })).tenantId;
    otherTenantId = (await prisma.tenant.create({ data: { nombre: suffix + '-other', slug: suffix + '-other' } })).tenantId;
    process.env.PERIODO_GUARD_ENABLED = 'false';
  });
  afterAll(async () => {
    if (oldGuard === undefined) delete process.env.PERIODO_GUARD_ENABLED; else process.env.PERIODO_GUARD_ENABLED = oldGuard;
    const ids = [tenantId, otherTenantId].filter(Boolean);
    if (ids.length) {
      await prisma.transferenciaBancaria.deleteMany({ where: { tenantId: { in: ids } } });
      await prisma.cuentaBancaria.deleteMany({ where: { tenantId: { in: ids } } });
      await prisma.tenant.deleteMany({ where: { tenantId: { in: ids } } });
    }
    await prisma.$disconnect();
  });

  it.each([{ montoDestino: 90 }, { tasaCambio: 2 }])('#111 rejects artificial value or FX in equal currency (%j)', async extra => {
    const p = await accounts();
    await expect(create(request(p, extra))).rejects.toThrow();
    expect(await balances(p)).toEqual([100, 0]);
    expect(await count(p)).toBe(0);
  });
  it('#112 transfers USD to USD at 1:1 without FX', async () => {
    const p = await accounts('USD');
    const row = await create(request(p));
    expect(row.transferencia.montoDestino).toBe(30);
    expect(await balances(p)).toEqual([70, 30]);
  });
  it('#111 cross FX must reject mismatched destination and preserve exact decimal', async () => {
    const p = await accounts('USD', 'CUP');
    await expect(create(request(p, { montoOrigen: 0.1, tasaCambio: 3, montoDestino: 9 }))).rejects.toThrow();
    expect(await balances(p)).toEqual([100, 0]);
    const row = await create(request(p, { montoOrigen: 0.1, tasaCambio: 3, montoDestino: 0.3 }));
    const persisted = await prisma.transferenciaBancaria.findUniqueOrThrow({ where: { transferenciaId: row.transferencia.transferenciaId } });
    expect(new Prisma.Decimal(persisted.montoDestino).eq('0.3')).toBe(true);
  });
  it('#114 disallows missing key before mutation', async () => {
    const p = await accounts();
    await expect(create(request(p, { idempotencyKey: undefined }))).rejects.toThrow();
    expect(await balances(p)).toEqual([100, 0]);
    expect(await count(p)).toBe(0);
  });
  it('#114 returns the same committed record on sequential and concurrent retry and rejects changed payload', async () => {
    const p = await accounts();
    const input = request(p);
    const [one, two] = await Promise.all([create(input), create(input)]);
    expect(two.transferencia.transferenciaId).toBe(one.transferencia.transferenciaId);
    expect((await create(input)).transferencia.transferenciaId).toBe(one.transferencia.transferenciaId);
    await expect(create({ ...input, montoOrigen: 1 })).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
    expect(await balances(p)).toEqual([70, 30]);
    expect(await count(p)).toBe(1);
    const other = await accounts('CUP', 'CUP', otherTenantId);
    const differentTenant = await create({ ...request(other), idempotencyKey: input.idempotencyKey }, user(otherTenantId));
    expect(differentTenant.transferencia.transferenciaId).not.toBe(one.transferencia.transferenciaId);
    expect(await balances(other)).toEqual([70, 30]);
  });
  it.each([[false, true], [true, false], [false, false]])('#115 denies plan/management omission (%s, %s)', async (feature, manage) => {
    const p = await accounts();
    const actor = user(tenantId, feature, manage);
    await expect(create(request(p), actor)).rejects.toThrow();
    await expect(AccountingOperationsMutationService.validateBankTransfer({
      cuentaOrigenId: p.a, cuentaDestinoId: p.b, monto: 30, motivo: 'R24',
    }, actor)).rejects.toThrow();
    expect(await balances(p)).toEqual([100, 0]);
    expect(await count(p)).toBe(0);
  });
});
