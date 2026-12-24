import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { assertDisposableDatabase, assertDisposableDatabaseIdentity } from '../../../../scripts/ci/disposable-database.mjs';
import type { AuthenticatedUser } from '@/lib/auth-middleware';

assertDisposableDatabase(process.env);
vi.mock('@/lib/services/audit-log-service', () => ({ AuditLogService: { log: vi.fn().mockResolvedValue(undefined) } }));

import { prisma } from '@/lib/prisma';
import { acquireAccountingTenantLock } from '@/features/contabilidad/services/accounting-tenant-lock-service';
import { AccountingOperationsMutationService } from '@/features/contabilidad/services/accounting-operations-mutation-service';

describe('transferencias bancarias concurrentes — PostgreSQL', { timeout: 30000 }, () => {
  const suffix = crypto.randomUUID();
  const oldEnabled = process.env.PERIODO_GUARD_ENABLED;
  const oldMode = process.env.PERIODO_CONTABLE_MODE;
  let tenantId = '';
  let otherTenantId = '';
  let origin = '';
  let destination = '';
  let otherBank = '';
  const user = (): AuthenticatedUser => ({ userId: 'integration-test', tenantId, name: 'Prueba',
    email: 'prueba@example.test', role: 'regularUser', isActive: true, tenantRole: 'manager',
    planFeatures: { 'transferencias-bancarias': true }, permissions: new Set(['financiero.bancos.gestionar']) });
  const input = (dest: string, amount = 70) => ({ cuentaOrigenId: origin, cuentaDestinoId: dest,
    montoOrigen: amount, motivo: 'Prueba de concurrencia', idempotencyKey: crypto.randomUUID() });

  beforeAll(async () => {
    const [identity] = await prisma.$queryRaw<Array<{ databaseName: string; roleName: string; serverPort: number }>>`
      SELECT current_database() AS "databaseName", current_user AS "roleName", inet_server_port() AS "serverPort"`;
    assertDisposableDatabaseIdentity(identity, process.env);
    tenantId = (await prisma.tenant.create({ data: { nombre: suffix, slug: suffix } })).tenantId;
    otherTenantId = (await prisma.tenant.create({ data: { nombre: `${suffix}-otro`, slug: `${suffix}-otro` } })).tenantId;
    const createBank = (owner: string, number: string, saldo: number) => prisma.cuentaBancaria.create({
      data: { tenantId: owner, numeroCuenta: `${suffix}-${number}`, nombreBanco: 'Prueba', tipoCuenta: 'CORRIENTE', moneda: 'CUP', saldo },
    });
    origin = (await createBank(tenantId, 'origen', 100)).cuentaId;
    destination = (await createBank(tenantId, 'destino', 0)).cuentaId;
    otherBank = (await createBank(otherTenantId, 'otro', 0)).cuentaId;
    process.env.PERIODO_GUARD_ENABLED = 'false';
  });

  afterAll(async () => {
    if (oldEnabled === undefined) delete process.env.PERIODO_GUARD_ENABLED; else process.env.PERIODO_GUARD_ENABLED = oldEnabled;
    if (oldMode === undefined) delete process.env.PERIODO_CONTABLE_MODE; else process.env.PERIODO_CONTABLE_MODE = oldMode;
    if (tenantId) await prisma.periodoContable.deleteMany({ where: { tenantId } });
    if (tenantId) await prisma.transferenciaBancaria.deleteMany({ where: { tenantId } });
    if (tenantId || otherTenantId) await prisma.cuentaBancaria.deleteMany({ where: { tenantId: { in: [tenantId, otherTenantId] } } });
    if (tenantId || otherTenantId) await prisma.tenant.deleteMany({ where: { tenantId: { in: [tenantId, otherTenantId] } } });
    await prisma.$disconnect();
  });

  it('solo permite una de dos transferencias que exceden conjuntamente el saldo', async () => {
    const outcomes = await Promise.allSettled([1, 2].map(() =>
      AccountingOperationsMutationService.createBankTransfer({ input: input(destination), user: user() })));
    expect(outcomes.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    const rejected = outcomes.find((result) => result.status === 'rejected');
    expect(rejected?.status === 'rejected' && String(rejected.reason)).toContain('Saldo insuficiente');
    const accounts = await prisma.cuentaBancaria.findMany({ where: { cuentaId: { in: [origin, destination] } } });
    expect(accounts.find((account) => account.cuentaId === origin)?.saldo).toBe(30);
    expect(accounts.find((account) => account.cuentaId === destination)?.saldo).toBe(70);
    expect(await prisma.transferenciaBancaria.count({ where: { tenantId } })).toBe(1);
  });

  it('rechaza cuenta de otro tenant sin modificar saldos', async () => {
    await expect(AccountingOperationsMutationService.createBankTransfer({ input: input(otherBank, 1), user: user() }))
      .rejects.toThrow('Cuenta destino no encontrada');
    expect((await prisma.cuentaBancaria.findUniqueOrThrow({ where: { cuentaId: otherBank } })).saldo).toBe(0);
    expect((await prisma.cuentaBancaria.findUniqueOrThrow({ where: { cuentaId: origin } })).saldo).toBe(30);
    expect(await prisma.transferenciaBancaria.count({ where: { tenantId } })).toBe(1);
  });

  it('espera el cierre y rechaza transferir en el período cerrado', async () => {
    await prisma.periodoContable.create({ data: { tenantId, tipo: 'MENSUAL', estado: 'ABIERTO',
      fechaInicio: new Date('2020-01-01T00:00:00Z'), fechaFin: new Date('2090-01-01T00:00:00Z') } });
    process.env.PERIODO_GUARD_ENABLED = '1';
    process.env.PERIODO_CONTABLE_MODE = 'enforce';
    let release!: () => void;
    let notify!: () => void;
    const locked = new Promise<void>((resolve) => { notify = resolve; });
    const proceed = new Promise<void>((resolve) => { release = resolve; });
    const closing = prisma.$transaction(async (tx) => {
      await acquireAccountingTenantLock(tx, tenantId);
      notify();
      await proceed;
      await tx.periodoContable.updateMany({ where: { tenantId }, data: { estado: 'CERRADO' } });
    }, { timeout: 10000 });
    await locked;
    let settled = false;
    const transfer = AccountingOperationsMutationService.createBankTransfer({ input: input(destination, 1), user: user() })
      .then(() => { settled = true; return null; }, (error: unknown) => { settled = true; return error; });
    try {
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(settled).toBe(false);
    } finally { release(); }
    await closing;
    expect(String(await transfer)).toContain('CERRADO');
    expect((await prisma.cuentaBancaria.findUniqueOrThrow({ where: { cuentaId: origin } })).saldo).toBe(30);
    expect(await prisma.transferenciaBancaria.count({ where: { tenantId } })).toBe(1);
  });
});
