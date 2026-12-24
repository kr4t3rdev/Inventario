import { randomUUID } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import { beforeAll, afterAll, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import type { AuthenticatedUser } from '@/lib/auth-middleware';
import { prisma } from '@/lib/prisma';
import { assertDisposableDatabase, assertDisposableDatabaseIdentity } from '../../../../scripts/ci/disposable-database.mjs';
import { withTestTenant } from '@/lib/db/tenant-context';
import { seedPlanContable, seedPlantillasGlobales } from '@/features/contabilidad-formal/services/seed-plan-contable';
import { updatePagoSalarioAction, deletePagoSalarioAction } from '../actions';
import { updateNominaHandler, deleteNominaHandler } from '@/features/empleados/api/nomina';
import { reconciliarGastoAdapter } from '@/features/contabilidad/api/reconciliacion-gastos-adapter';
import { applyPagoGastoWorkflow } from '@/lib/services/pago-gastos-workflow';
import { guardAccountingWriteInTransaction } from '@/features/contabilidad/services/period-close-write-guard';

assertDisposableDatabase(process.env);
const auth = vi.hoisted(() => ({ user: null as AuthenticatedUser | null }));
vi.mock('@/lib/server-actions/get-current-user', () => ({ getCurrentUser: async () => auth.user }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/services/audit-log-service', () => ({ AuditLogService: { log: vi.fn(async () => null), logStrict: vi.fn(async () => null) } }));
const suffix = randomUUID().replaceAll('-', '');
const tenantId = `r22_payroll_${suffix}`, userId = `r22_user_${suffix}`;
const previousMode = process.env.CONTABILIDAD_FORMAL_MODE;
const previousNoCash = process.env.CONTABILIDAD_FORMAL_NO_CASH_MODE;
const now = new Date(), periodo = now.toISOString().slice(0,7);
let empleadoId = '', cuentaId = '', tipoPagoId = '';
const actor = (): AuthenticatedUser => ({ userId, name: suffix, email: `${userId}@test.local`, role: 'admin', isActive: true, tenantId, tenantRole: 'manager', planFeatures: { empleados: true, nomina: true, contabilidad: true } });
const scoped = <T>(fn: () => Promise<T>) => withTestTenant(tenantId, fn);
const makePayroll = () => scoped(() => prisma.pagosalario.create({ data: { tenantId, empleadoId, salario: 100, periodo } }));
const payInput = (pgId: string, monto = 100) => ({ tenantId, tipoGasto: 'salario' as const, referenciaId: pgId, pgId, cuentaId, tipoPagoId, monto, moneda: 'CUP', descripcion: 'QA nómina', estado: 'PAGADA' as const, reconciliadoPor: userId, fechaPago: now, fechaReconciliacion: now.toISOString() });
const pay = (pgId: string, monto = 100) => scoped(() => reconciliarGastoAdapter(payInput(pgId, monto), actor()));
const apiEdit = (id: string, body: object) => scoped(() => updateNominaHandler(new NextRequest('http://localhost/nomina/' + id, { method: 'PATCH', body: JSON.stringify(body) }), { params: Promise.resolve({ id }) }, actor()));
const apiDelete = (id: string) => scoped(() => deleteNominaHandler(new NextRequest('http://localhost/nomina/' + id, { method: 'DELETE' }), { params: Promise.resolve({ id }) }, actor()));
const bank = async () => Number((await prisma.cuentaBancaria.findUniqueOrThrow({ where: { cuentaId } })).saldo);
const paidCount = (pgId: string) => prisma.reconciliacionGasto.count({ where: { tenantId, pgId } });

beforeAll(async () => {
  const [identity] = await prisma.$queryRaw<Array<{ databaseName: string; roleName: string; serverPort: number }>>`
    SELECT current_database() AS "databaseName", current_user AS "roleName", inet_server_port() AS "serverPort"
  `;
  assertDisposableDatabaseIdentity(identity, process.env);
  process.env.CONTABILIDAD_FORMAL_MODE = 'enforce';
  process.env.CONTABILIDAD_FORMAL_NO_CASH_MODE = 'enforce';
  auth.user = actor();
  await prisma.tenant.create({ data: { tenantId, nombre: suffix, slug: suffix } });
  await prisma.user.create({ data: { userId, name: suffix, email: actor().email, password: 'synthetic-only' } });
  await prisma.moneda.upsert({ where: { codigo: 'CUP' }, create: { codigo: 'CUP', nombre: 'CUP', simbolo: 'CUP' }, update: {} });
  await prisma.moneda.upsert({ where: { codigo: 'USD' }, create: { codigo: 'USD', nombre: 'USD', simbolo: 'USD' }, update: {} });
  await scoped(async () => {
    await prisma.periodoContable.create({ data: { tenantId, tipo: 'MENSUAL', estado: 'ABIERTO', fechaInicio: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)), fechaFin: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0, 23, 59, 59, 999)) } });
    await prisma.tenantAccountingPolicy.create({ data: { tenantId, functionalCurrencyCode: 'CUP', updatedBy: userId } });
    await prisma.$transaction(tx => seedPlanContable(tx as never, tenantId));
    await seedPlantillasGlobales(prisma as never);
    await prisma.tenantLicense.create({ data: { tenantId, activa: true, expiracion: new Date(Date.now() + 86400000), features: { 'contabilidad-formal': true } } });
    empleadoId = (await prisma.empleado.create({ data: { tenantId, nombre: suffix, apellido: 'QA', cargo: 'QA', salarioBases: 100, fechaContratacion: now } })).empleadoId;
    cuentaId = (await prisma.cuentaBancaria.create({ data: { tenantId, nombreBanco: suffix, numeroCuenta: suffix, tipoCuenta: 'CORRIENTE', moneda: 'CUP', saldo: 1000 } })).cuentaId;
    tipoPagoId = (await prisma.tipoPago.create({ data: { tenantId, nombre: suffix, requiereCuenta: false } })).tipoId;
  });
});
afterAll(() => { if (previousMode === undefined) delete process.env.CONTABILIDAD_FORMAL_MODE; else process.env.CONTABILIDAD_FORMAL_MODE = previousMode; if (previousNoCash === undefined) delete process.env.CONTABILIDAD_FORMAL_NO_CASH_MODE; else process.env.CONTABILIDAD_FORMAL_NO_CASH_MODE = previousNoCash; auth.user = null; });

describe('R22 #97–100 conservación de pagos nómina', () => {
  it('97 web no cambia salario pagado, permite observaciones', async () => {
    const { pgId } = await makePayroll();
    await pay(pgId);
    const before = await bank();
    expect((await updatePagoSalarioAction({ pgId, salario: 120 })).success).toBe(false);
    expect((await updatePagoSalarioAction({ pgId, salario: 80 })).success).toBe(false);
    expect((await updatePagoSalarioAction({ pgId, observaciones: 'nota' })).success).toBe(true);
    expect(await prisma.pagosalario.findUniqueOrThrow({ where: { pgId } })).toMatchObject({ salario: 100, observaciones: 'nota' });
    expect(await paidCount(pgId)).toBe(1);
    expect(await bank()).toBe(before);
  });
  it('97 API no cambia salario pagado, permite observaciones; pendiente sí editable', async () => {
    const { pgId } = await makePayroll();
    await pay(pgId);
    expect((await apiEdit(pgId, { salario: 120 })).status).toBe(409);
    expect((await apiEdit(pgId, { salario: 80 })).status).toBe(409);
    expect((await apiEdit(pgId, { observaciones: 'nota api' })).status).toBe(200);
    expect(await prisma.pagosalario.findUniqueOrThrow({ where: { pgId } })).toMatchObject({ salario: 100, observaciones: 'nota api' });
    const pending = await makePayroll();
    expect((await apiEdit(pending.pgId, { salario: 120 })).status).toBe(200);
  });
  it('98 web revierte pago original y restaura banco/fecha de evidencia', async () => {
    const { pgId } = await makePayroll();
    const before = await bank();
    await pay(pgId);
    const rec = await prisma.reconciliacionGasto.findFirstOrThrow({ where: { tenantId, pgId } });
    expect(await bank()).toBe(before - 100);
    expect((await deletePagoSalarioAction(pgId)).success).toBe(true);
    expect(await bank()).toBe(before);
    expect(await prisma.pagosalario.findUnique({ where: { pgId } })).toBeNull();
    expect(await prisma.evidenciaReversoBancario.findFirst({ where: { tenantId, origenId: rec.reconciliacionId } })).toMatchObject({ fechaOriginal: rec.fechaReconciliacion, montoOriginalFirmado: expect.anything() });
    const entry = await prisma.asiento.findFirst({ where: { tenantId, origenTipo: 'reconciliacion_gasto', origenId: rec.reconciliacionId } });
    expect(entry?.estado).toBe('ANULADO');
    const other = await makePayroll();
    await pay(other.pgId);
    expect((await apiDelete(other.pgId)).status).toBe(200);
    expect(await bank()).toBe(before);
  });
  it('99 reintento de pago y eliminación no generan ciclo de locks', async () => {
    const { pgId } = await makePayroll();
    const before = await bank();
    await pay(pgId);
    let deletion: ReturnType<typeof deletePagoSalarioAction> | undefined;
    const retry = scoped(() => prisma.$transaction(async tx => {
      await guardAccountingWriteInTransaction({ client: tx, tenantId, businessDate: now, actorId: userId });
      const [{ pid }] = await tx.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`;
      deletion = deletePagoSalarioAction(pgId);
      // Deterministic barrier: wait until the real delete transaction is blocked by the accounting lock.
      const deadline = Date.now() + 3500;
      let blocked = false;
      while (Date.now() < deadline) {
        const [row] = await tx.$queryRaw<Array<{ blocked: boolean }>>`
          SELECT EXISTS(
            SELECT 1 FROM pg_locks holder JOIN pg_locks waiter USING (locktype, database, classid, objid, objsubid)
            WHERE holder.pid = ${pid} AND holder.granted AND holder.locktype = 'advisory' AND NOT waiter.granted
          ) AS blocked
        `;
        if (row.blocked) { blocked = true; break; }
        await wait(20);
      }
      expect(blocked).toBe(true);
      return applyPagoGastoWorkflow(tx, payInput(pgId));
    }, { timeout: 15000 })).then(() => ({ code: 'UNEXPECTED' }), e => ({ code: e.code, message: e.message, meta: e.meta }));
    const retryResult = await retry;
    expect(deletion).toBeDefined();
    const deleted = await deletion;
    // Log only synthetic error metadata for precise RED deadlock classification.
    console.log('r22 #99 outcomes', JSON.stringify({ retryResult, deleted }));
    expect(retryResult.code).toBe('GASTO_YA_RECONCILIADO');
    expect(deleted?.success).toBe(true);
    expect(await bank()).toBe(before);
    expect(await paidCount(pgId)).toBe(0);
  });
});
