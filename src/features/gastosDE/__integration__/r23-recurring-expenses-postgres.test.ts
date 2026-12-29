import { randomUUID } from 'node:crypto';
import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { assertDisposableDatabase, assertDisposableDatabaseIdentity } from '../../../../scripts/ci/disposable-database.mjs';
import { prisma } from '@/lib/prisma';
import { withTestTenant } from '@/lib/db/tenant-context';
import { getCurrentUser } from '@/lib/server-actions/get-current-user';
import { authenticateUser } from '@/lib/auth-middleware';
import { GET as concepts, POST as submitExpense } from '@/app/api/mobile/v1/expense-captures/route';
import { acquireAccountingTenantLock } from '@/features/contabilidad/services/accounting-tenant-lock-service';
import { crearGastoRecurrenteAction, generarGastosRecurrentesAction, updateGastoRecurrenteAction } from '../recurrentes';

assertDisposableDatabase(process.env);
vi.mock('@/lib/server-actions/get-current-user');
vi.mock('@/lib/auth-middleware', async original => ({
  ...await original<typeof import('@/lib/auth-middleware')>(), authenticateUser: vi.fn(),
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
let tenantId = '', userId = '';
const now = new Date();
const due = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
const period = due.toISOString().slice(0, 7);
const inside = <T>(cb: () => Promise<T>) => withTestTenant(tenantId, cb);
const generate = () => inside(() => generarGastosRecurrentesAction({}));
const actor = () => ({
  tenantId, userId, name: 'Fixture', email: 'fixture@test.invalid', role: 'admin' as const, isActive: true, planFeatures: { gastos: true },
});
beforeEach(async () => {
  const [identity] = await prisma.$queryRaw<Array<{ databaseName: string; roleName: string; serverPort: number }>>`
    SELECT current_database() AS "databaseName", current_user AS "roleName", inet_server_port() AS "serverPort"`;
  assertDisposableDatabaseIdentity(identity, process.env);
  const prefix = 'r23-recurring-' + randomUUID();
  tenantId = (await prisma.tenant.create({ data: { nombre: prefix, slug: prefix } })).tenantId;
  userId = (await prisma.user.create({ data: { name: prefix, email: prefix + '@test.invalid', password: 'fixture' } })).userId;
  vi.mocked(getCurrentUser).mockImplementation(async () => actor());
  vi.mocked(authenticateUser).mockImplementation(async () => ({ user: {
    ...actor(), tenantRole: 'manager', permissions: new Set(['financiero.gastos.acceder']),
  } }));
});
async function plantilla(monto = 150000, moneda = 'CUP') {
  return (await prisma.gastoRecurrente.create({ data: { tenantId, nombre: randomUUID(), monto, moneda,
    frecuencia: 'MENSUAL', diaGeneracion: 1, proximaGeneracion: due } })).gastoRecurrenteId;
}
async function accountingPeriod(estado: 'ABIERTO' | 'CERRADO' | 'APROBADO' | 'EN_CIERRE' = 'ABIERTO') {
  return prisma.periodoContable.create({ data: { tenantId, tipo: 'MENSUAL', estado, fechaInicio: due,
    fechaFin: new Date(next.getTime() - 1) } });
}
const rows = (id: string) => prisma.gastosDE.findMany({ where: { tenantId, gastoRecurrenteId: id } });
const read = (id: string) => prisma.gastoRecurrente.findUniqueOrThrow({ where: { gastoRecurrenteId: id } });
async function unchanged(id: string) {
  expect(await rows(id)).toHaveLength(0);
  expect((await read(id)).proximaGeneracion).toEqual(due);
}
async function waitBlocked(pid: number, count = 1) {
  for (let attempt = 0; attempt < 120; attempt++) {
    const [{ n }] = await prisma.$queryRaw<Array<{ n: bigint }>>`
      WITH RECURSIVE waiting(pid) AS (
        SELECT ${pid}::int UNION SELECT a.pid FROM pg_stat_activity a JOIN waiting w
        ON w.pid = ANY(pg_blocking_pids(a.pid)) WHERE a.wait_event_type = 'Lock'
      ) SELECT count(*) - 1 AS n FROM waiting`;
    if (Number(n) >= count) return;
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  throw new Error('No se alcanzó barrera PostgreSQL');
}
describe('R23 recurrent expenses', () => {
  it('guarda un gasto móvil pendiente y recupera su recibo aun después del cierre', async () => {
    const accounting = await accountingPeriod();
    const concept = await prisma.gastoConcepto.create({ data: { tenantId, nombre: 'Transporte' } });
    const url = 'https://example.test/api/mobile/v1/expense-captures';
    const key = randomUUID();
    const send = (monto: number, clave = key) => submitExpense(new NextRequest(url, {
      method: 'POST', headers: { 'Idempotency-Key': clave },
      body: JSON.stringify({ conceptoId: concept.conceptoId, periodo: period,
        monto, descripcion: 'Taxi', proveedor: 'Proveedor de prueba', comprobante: '' }),
    }));
    expect(await (await concepts(new NextRequest(url))).json()).toMatchObject({
      items: [{ id: concept.conceptoId, nombre: 'Transporte' }],
    });
    const [first, retry] = await Promise.all([send(15), send(15)]);
    expect(first.status).toBe(200);
    expect(retry.status).toBe(200);
    const receipt = await first.json();
    expect(await retry.json()).toEqual(receipt);
    expect((await send(16)).status).toBe(409);
    await prisma.periodoContable.update({
      where: { periodoId: accounting.periodoId }, data: { estado: 'CERRADO' },
    });
    expect(await (await send(15)).json()).toEqual(receipt);
    expect((await send(15, randomUUID())).status).toBe(422);
    expect(await prisma.gastosDE.findMany({ where: { tenantId } })).toMatchObject([
      { gastosDEId: receipt.id, monto: 15, estado: 'PENDIENTE' },
    ]);
  });
  it('cierre que gana la barrera impide la primera captura móvil y no crea recibo', async () => {
    const accounting = await accountingPeriod();
    const concept = await prisma.gastoConcepto.create({ data: { tenantId, nombre: 'Transporte' } });
    const key = randomUUID();
    const send = () => submitExpense(new NextRequest('https://example.test/api/mobile/v1/expense-captures', {
      method: 'POST', headers: { 'Idempotency-Key': key },
      body: JSON.stringify({ conceptoId: concept.conceptoId, periodo: period,
        monto: 15, descripcion: 'Taxi', proveedor: 'Proveedor de prueba', comprobante: '' }),
    }));
    let pending: ReturnType<typeof send> | undefined;
    await prisma.$transaction(async tx => {
      await acquireAccountingTenantLock(tx, tenantId);
      const [{ pid }] = await tx.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`;
      pending = send();
      await waitBlocked(pid);
      await tx.periodoContable.update({ where: { periodoId: accounting.periodoId }, data: { estado: 'CERRADO' } });
    }, { timeout: 12000 });
    const response = await pending!;
    expect(response.status).toBe(422);
    expect(await prisma.gastosDE.count({ where: { tenantId } })).toBe(0);
    expect(await prisma.gastoMovilRecibo.count({ where: { tenantId, clave: key } })).toBe(0);
  }, 15000);

  it('captura que obtiene el bloqueo antes del cierre deja un gasto y recibo recuperable', async () => {
    const accounting = await accountingPeriod();
    const concept = await prisma.gastoConcepto.create({ data: { tenantId, nombre: 'Transporte' } });
    const key = randomUUID();
    const send = () => submitExpense(new NextRequest('https://example.test/api/mobile/v1/expense-captures', {
      method: 'POST', headers: { 'Idempotency-Key': key },
      body: JSON.stringify({ conceptoId: concept.conceptoId, periodo: period,
        monto: 15, descripcion: 'Taxi', proveedor: 'Proveedor de prueba', comprobante: '' }),
    }));
    let capture: ReturnType<typeof send> | undefined;
    let closing: Promise<unknown> | undefined;
    await prisma.$transaction(async tx => {
      const [{ pid }] = await tx.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`;
      await tx.$queryRaw`SELECT "conceptoId" FROM "GastoConcepto" WHERE "conceptoId" = ${concept.conceptoId} FOR UPDATE`;
      capture = send();
      await waitBlocked(pid);
      closing = prisma.$transaction(async closeTx => {
        await acquireAccountingTenantLock(closeTx, tenantId);
        await closeTx.periodoContable.update({ where: { periodoId: accounting.periodoId }, data: { estado: 'CERRADO' } });
      }, { timeout: 12000 });
      await waitBlocked(pid, 2);
    }, { timeout: 12000 });
    const response = await capture!;
    expect(response.status).toBe(200);
    const receipt = await response.json();
    await closing;
    expect(await (await send()).json()).toEqual(receipt);
    expect(await prisma.gastosDE.findMany({ where: { tenantId } })).toMatchObject([
      { gastosDEId: receipt.id, monto: 15, estado: 'PENDIENTE' },
    ]);
    expect(await prisma.gastoMovilRecibo.count({ where: { tenantId, clave: key } })).toBe(1);
  }, 15000);

  it.each([[1,'CUP'], [49,'CUP'], [50,'CUP'], [149,'CUP'], [10000,'USD'], [10000,'EUR']] as const)
    ('106 rejects historical amount not representable (%s %s) without cursor advance', async (amount, currency) => {
      await accountingPeriod();
      const id = await plantilla(amount, currency);
      const r = await generate();
      expect(r).toMatchObject({ success: true, data: { generados: 0, bloqueados: [{ gastoRecurrenteId: id, periodo: period, codigo: 'MONTO_NO_REPRESENTABLE' }] } });
      await unchanged(id);
    });
  it.each([[149,'CUP'], [10000,'USD']] as const)('106 rejects invalid new template (%s %s)', async (monto, moneda) => {
    expect(await inside(() => crearGastoRecurrenteAction({ nombre: 'Renta', monto, moneda, frecuencia: 'MENSUAL', diaGeneracion: 1 })))
      .toMatchObject({ success: false });
    expect(await prisma.gastoRecurrente.count({ where: { tenantId } })).toBe(0);
  });
  it('106 permits describing/disabling historical unsupported template without rewriting currency or amount', async () => {
    const id = await plantilla(149, 'USD');
    expect(await inside(() => updateGastoRecurrenteAction({ gastoRecurrenteId: id, nombre: 'Revisar', activo: false })))
      .toMatchObject({ success: true });
    expect(await read(id)).toMatchObject({ moneda: 'USD', monto: 149, activo: false, nombre: 'Revisar' });
    expect(await inside(() => updateGastoRecurrenteAction({ gastoRecurrenteId: id, activo: true })))
      .toMatchObject({ success: false });
    expect(await read(id)).toMatchObject({ activo: false, moneda: 'USD', monto: 149 });
  });
  it('106 exact whole CUP survives cents-to-units conversion and replay', async () => {
    await accountingPeriod();
    const id = await plantilla(1500);
    expect(await generate()).toMatchObject({ success: true, data: { generados: 1 } });
    expect(await rows(id)).toMatchObject([{ periodo: period, monto: 15, estado: 'PENDIENTE' }]);
    expect((await read(id)).proximaGeneracion).toEqual(next);
    expect(await generate()).toMatchObject({ success: true, data: { generados: 0 } });
    expect(await rows(id)).toHaveLength(1);
  });
  it.each(['CERRADO','APROBADO','EN_CIERRE'] as const)('107 rejects creation in period %s and preserves cursor', async estado => {
    await accountingPeriod(estado);
    const id = await plantilla();
    expect(await generate()).toMatchObject({ success: true, data: { generados: 0 } });
    await unchanged(id);
  });
  it('107 concurrent closure wins before generation writes', async () => {
    const p = await accountingPeriod();
    const id = await plantilla();
    let pending: ReturnType<typeof generate> | undefined;
    await prisma.$transaction(async tx => {
      await acquireAccountingTenantLock(tx, tenantId);
      const [{ pid }] = await tx.$queryRaw<Array<{pid:number}>>`SELECT pg_backend_pid() AS pid`;
      await tx.$queryRaw`SELECT "gastoRecurrenteId" FROM "gastos_recurrentes" WHERE "gastoRecurrenteId" = ${id} FOR UPDATE`;
      pending = generate();
      await waitBlocked(pid);
      await tx.periodoContable.update({ where: { periodoId: p.periodoId }, data: { estado: 'CERRADO' } });
    }, { timeout: 12000 });
    expect(await pending).toMatchObject({ success: true, data: { generados: 0 } });
    await unchanged(id);
  }, 15000);
  it('108 refuses schedule edit that would silently skip overdue cycle', async () => {
    const id = await plantilla();
    expect(await inside(() => updateGastoRecurrenteAction({ gastoRecurrenteId: id, diaGeneracion: 10, frecuencia: 'TRIMESTRAL' })))
      .toMatchObject({ success: false });
    expect(await read(id)).toMatchObject({ proximaGeneracion: due, diaGeneracion: 1, frecuencia: 'MENSUAL' });
  });
  it('108 future schedule edit preserves the next due month, valid whole amount and explicit currency', async () => {
    const id = await plantilla();
    const future = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 3, 1));
    await prisma.gastoRecurrente.update({ where: { gastoRecurrenteId: id }, data: { proximaGeneracion: future } });
    expect(await inside(() => updateGastoRecurrenteAction({ gastoRecurrenteId: id, diaGeneracion: 10, frecuencia: 'TRIMESTRAL', monto: 20000, moneda: 'CUP' })))
      .toMatchObject({ success: true });
    const expected = new Date(future); expected.setUTCDate(10);
    expect(await read(id)).toMatchObject({ diaGeneracion: 10, frecuencia: 'TRIMESTRAL', proximaGeneracion: expected, monto: 20000, moneda: 'CUP' });
  });
  it('108 concurrent deactivation + schedule update cannot be overwritten by old snapshot', async () => {
    await accountingPeriod();
    const id = await plantilla();
    const future = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 10));
    let pending: ReturnType<typeof generate> | undefined;
    await prisma.$transaction(async tx => {
      await acquireAccountingTenantLock(tx, tenantId);
      const [{ pid }] = await tx.$queryRaw<Array<{pid:number}>>`SELECT pg_backend_pid() AS pid`;
      await tx.$queryRaw`SELECT "gastoRecurrenteId" FROM "gastos_recurrentes" WHERE "gastoRecurrenteId" = ${id} FOR UPDATE`;
      pending = generate();
      await waitBlocked(pid);
      await tx.gastoRecurrente.update({ where: { gastoRecurrenteId: id }, data: {
        activo: false, diaGeneracion: 10, proximaGeneracion: future, frecuencia: 'TRIMESTRAL', monto: 9900,
      } });
    }, { timeout: 12000 });
    expect(await pending).toMatchObject({ success: true, data: { generados: 0 } });
    expect(await rows(id)).toHaveLength(0);
    expect(await read(id)).toMatchObject({ activo: false, diaGeneracion: 10, proximaGeneracion: future, frecuencia: 'TRIMESTRAL', monto: 9900 });
  }, 15000);
  it('108 preserves backlog beyond the twelve-cycle execution cap', async () => {
    const id = await plantilla(), start = new Date(due); start.setUTCMonth(start.getUTCMonth() - 12);
    await prisma.gastoRecurrente.update({ where: { gastoRecurrenteId: id }, data: { proximaGeneracion: start } });
    await prisma.periodoContable.createMany({ data: Array.from({ length: 13 }, (_, index) => {
      const fechaInicio = new Date(start); fechaInicio.setUTCMonth(start.getUTCMonth() + index);
      const end = new Date(fechaInicio); end.setUTCMonth(end.getUTCMonth() + 1);
      return { tenantId, tipo: 'MENSUAL' as const, estado: 'ABIERTO' as const, fechaInicio, fechaFin: new Date(end.getTime() - 1) };
    }) });
    expect(await generate()).toMatchObject({ success: true, data: { generados: 12 } });
    expect((await read(id)).proximaGeneracion).toEqual(due);
    expect(await generate()).toMatchObject({ success: true, data: { generados: 1 } });
    expect(await rows(id)).toHaveLength(13);
  });
  it('108 competing generators complete with single expense and monotone cursor', async () => {
    await accountingPeriod();
    const id = await plantilla();
    let a: ReturnType<typeof generate> | undefined, b: ReturnType<typeof generate> | undefined;
    await prisma.$transaction(async tx => {
      await acquireAccountingTenantLock(tx, tenantId);
      const [{ pid }] = await tx.$queryRaw<Array<{pid:number}>>`SELECT pg_backend_pid() AS pid`;
      await tx.$queryRaw`SELECT "gastoRecurrenteId" FROM "gastos_recurrentes" WHERE "gastoRecurrenteId" = ${id} FOR UPDATE`;
      a = generate(); b = generate();
      await waitBlocked(pid, 2);
    }, { timeout: 12000 });
    const outcomes = await Promise.all([a!,b!]);
    expect(outcomes.every(r => r.success)).toBe(true);
    expect(await rows(id)).toHaveLength(1);
    expect((await read(id)).proximaGeneracion).toEqual(next);
  }, 15000);
});
