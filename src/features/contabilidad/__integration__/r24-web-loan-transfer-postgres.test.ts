import { NextRequest } from 'next/server';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { assertDisposableDatabase, assertDisposableDatabaseIdentity } from '../../../../scripts/ci/disposable-database.mjs';
import { prisma } from '@/lib/prisma';
import { withTestTenant } from '@/lib/db/tenant-context';
import type { AuthenticatedUser } from '@/lib/auth-middleware';
import { POST as loanPost } from '@/app/api/contabilidad/prestamos-cash/route';
import { acquireAccountingTenantLock } from '../services/accounting-tenant-lock-service';
import { AccountingOperationsMutationService } from '../services/accounting-operations-mutation-service';

assertDisposableDatabase(process.env);
vi.mock('@/lib/auth-middleware', async original => ({
  ...await original<typeof import('@/lib/auth-middleware')>(),
  withAuthPost: (handler: (request: NextRequest, context: unknown, user: AuthenticatedUser) => Promise<Response>) =>
    (request: NextRequest, context: unknown) => handler(request, context, actor()),
}));

const prefix = 'r24-loan-race-' + randomUUID();
let tenantId = '', userId = '', clienteId = '', origin = '', destination = '';
const actor = (): AuthenticatedUser => ({
  userId, tenantId, name: prefix, email: prefix + '@test.invalid', role: 'admin',
  isActive: true, tenantRole: 'manager',
  planFeatures: { contabilidad: true, 'prestamos-cash': true, 'transferencias-bancarias': true },
  permissions: new Set(['financiero.contabilidad.acceder', 'financiero.bancos.gestionar']),
});
const scoped = <T>(fn: () => Promise<T>) => withTestTenant(tenantId, fn);
const old = { guard: process.env.PERIODO_GUARD_ENABLED, formal: process.env.CONTABILIDAD_FORMAL_MODE };
beforeAll(async () => {
  const [identity] = await prisma.$queryRaw<Array<{ databaseName: string; roleName: string; serverPort: number }>>`
    SELECT current_database() AS "databaseName", current_user AS "roleName", inet_server_port() AS "serverPort"`;
  assertDisposableDatabaseIdentity(identity, process.env);
  process.env.PERIODO_GUARD_ENABLED = 'false';
  process.env.CONTABILIDAD_FORMAL_MODE = 'off';
  tenantId = (await prisma.tenant.create({ data: { nombre: prefix, slug: prefix } })).tenantId;
  userId = (await prisma.user.create({ data: { name: prefix, email: actor().email, password: 'synthetic-only' } })).userId;
  await prisma.moneda.createMany({ data: [{ codigo: 'CUP', nombre: 'CUP', simbolo: 'CUP' }], skipDuplicates: true });
  await prisma.tenantAccountingPolicy.create({ data: { tenantId, functionalCurrencyCode: 'CUP', updatedBy: userId } });
  const account = (saldo: number) => prisma.cuentaBancaria.create({ data: {
    tenantId, nombreBanco: prefix, numeroCuenta: randomUUID(), tipoCuenta: 'CORRIENTE', moneda: 'CUP', saldo,
  } });
  origin = (await account(100)).cuentaId;
  destination = (await account(0)).cuentaId;
  clienteId = (await prisma.cliente.create({ data: { tenantId, nombre: prefix } })).clienteId;
  await prisma.tipoPago.create({ data: { tenantId, nombre: 'Transferencia' } });
});
afterAll(() => {
  if (old.guard === undefined) delete process.env.PERIODO_GUARD_ENABLED;
  else process.env.PERIODO_GUARD_ENABLED = old.guard;
  if (old.formal === undefined) delete process.env.CONTABILIDAD_FORMAL_MODE;
  else process.env.CONTABILIDAD_FORMAL_MODE = old.formal;
});

async function waitForBlocked(count: number) {
  for (let n = 0; n < 120; n++) {
    const [row] = await prisma.$queryRaw<Array<{ blocked: bigint }>>`
      SELECT count(*) AS blocked FROM pg_stat_activity
      WHERE datname = current_database() AND pid <> pg_backend_pid() AND wait_event_type = 'Lock'
      AND (query LIKE '%UPDATE%CuentaBancaria%' OR query LIKE '%pg_advisory_xact_lock%')`;
    if (Number(row.blocked) >= count) return;
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  throw new Error('No se alcanzó la barrera de dos escritores PostgreSQL');
}

describe('R24 web préstamos frente al traslado real', () => {
  it('#116 permite exactamente el traslado de 70 y rechaza el préstamo concurrente sobre 100', async () => {
    let loan!: Promise<Response>;
    // Commit a legitimate transfer using the same tenant lock and row mutations
    // as the transfer writer. Keep it uncommitted until the real web loan POST
    // reaches a database lock on a different connection.
    await scoped(() => prisma.$transaction(async tx => {
      await acquireAccountingTenantLock(tx, tenantId);
      await tx.cuentaBancaria.update({ where: { cuentaId: origin, tenantId }, data: { saldo: { decrement: 70 } } });
      await tx.cuentaBancaria.update({ where: { cuentaId: destination, tenantId }, data: { saldo: { increment: 70 } } });
      await tx.transferenciaBancaria.create({ data: {
        tenantId, cuentaOrigenId: origin, cuentaDestinoId: destination, montoOrigen: 70, montoDestino: 70,
        monedaOrigen: 'CUP', monedaDestino: 'CUP', motivo: 'R24 race', numeroComprobante: 'TRF-000001',
        fechaTransferencia: new Date(), comprobanteGenerado: true,
      } });
      loan = scoped(() => loanPost(new NextRequest('http://localhost/api/contabilidad/prestamos-cash', {
        method: 'POST', body: JSON.stringify({ clienteId, cuentaBancariaId: origin, montoCapital: 70, moneda: 'CUP' }),
      }), {}));
      await waitForBlocked(1);
    }, { timeout: 15000 }));
    const result = await loan;
    const [a, b] = await Promise.all([
      prisma.cuentaBancaria.findUniqueOrThrow({ where: { cuentaId: origin } }),
      prisma.cuentaBancaria.findUniqueOrThrow({ where: { cuentaId: destination } }),
    ]);
    // Snapshot all evidence before asserting; RED demonstrates the actual balance.
    expect({ status: result.status, origin: a.saldo, destination: b.saldo,
      transfers: await prisma.transferenciaBancaria.count({ where: { tenantId } }),
      loans: await prisma.prestamoCash.count({ where: { tenantId } }),
      receivables: await prisma.cuentaPorCobrar.count({ where: { tenantId } }),
      reconciliations: await prisma.reconciliacionVenta.count({ where: { tenantId } }),
    }).toEqual({ status: 400, origin: 30, destination: 70, transfers: 1, loans: 0, receivables: 0, reconciliations: 0 });
  }, 20000);
  it('#116 serializa ambos escritores reales y conserva un único movimiento ante saldo insuficiente', async () => {
    const account = (saldo: number) => prisma.cuentaBancaria.create({ data: {
      tenantId, nombreBanco: prefix, numeroCuenta: randomUUID(), tipoCuenta: 'CORRIENTE', moneda: 'CUP', saldo,
    } });
    const source = (await account(100)).cuentaId;
    const target = (await account(0)).cuentaId;
    const input = { cuentaOrigenId: source, cuentaDestinoId: target, montoOrigen: 70,
      motivo: 'R24 race service', idempotencyKey: randomUUID() };
    const request = (amount: number) => new NextRequest('http://localhost/api/contabilidad/prestamos-cash', {
      method: 'POST', body: JSON.stringify({ clienteId, cuentaBancariaId: source, montoCapital: amount, moneda: 'CUP' }),
    });
    let transfer!: Promise<unknown>, loan!: Promise<Response>;
    await prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT 1 FROM "CuentaBancaria" WHERE "cuentaId" = ${source} FOR UPDATE`;
      transfer = scoped(() => AccountingOperationsMutationService.createBankTransfer({ input, user: actor() }));
      await waitForBlocked(1);
      loan = scoped(() => loanPost(request(70), {}));
      await waitForBlocked(2);
    }, { timeout: 15000 });
    await transfer;
    expect((await loan).status).toBe(400);
    expect((await prisma.cuentaBancaria.findUniqueOrThrow({ where: { cuentaId: source } })).saldo).toBe(30);
    expect((await prisma.cuentaBancaria.findUniqueOrThrow({ where: { cuentaId: target } })).saldo).toBe(70);
    expect(await prisma.transferenciaBancaria.count({ where: { tenantId, cuentaOrigenId: source } })).toBe(1);
    expect(await prisma.prestamoCash.count({ where: { tenantId, cuentaBancariaId: source } })).toBe(0);
    // Positive control: an ordinary web request still creates a genuine loan
    // with linked reconciliation, rather than merely rejecting all requests.
    const accepted = await scoped(() => loanPost(request(10), {}));
    expect(accepted.status).toBe(201);
    const { prestamo } = await accepted.json();
    expect((await prisma.cuentaBancaria.findUniqueOrThrow({ where: { cuentaId: source } })).saldo).toBe(20);
    expect(await prisma.reconciliacionVenta.count({ where: { tenantId, prestamoCashId: prestamo.id,
      tipoReconciliacion: 'PRESTAMO_CASH_DESEMBOLSO' } })).toBe(1);
  }, 20000);
});
