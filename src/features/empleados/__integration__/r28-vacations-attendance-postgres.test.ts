import { beforeAll, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getCurrentUser } from '@/lib/server-actions/get-current-user';
import type { AuthenticatedUser } from '@/lib/auth-middleware';
import { calculateNominaAction, createVacacionAction, registerAsistenciaAction, updateAsistenciaAction } from '../actions';
import { createVacacionHandler, deleteVacacionHandler, updateVacacionHandler } from '../api/vacaciones';
import { postAsistenciaHandler } from '../api/asistencia';
import { calculateNominaHandler } from '../api/nomina';
import { VacationAccrualService } from '@/lib/vacation-accrual-service';
import { assertDisposableDatabase, assertDisposableDatabaseIdentity } from '../../../../scripts/ci/disposable-database.mjs';

assertDisposableDatabase(process.env);
vi.mock('@/lib/server-actions/get-current-user');
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
const prefix = 'r28-hr-' + crypto.randomUUID();
let tenantId = '', userId = '';
const actor = (): AuthenticatedUser => ({ tenantId, userId, name: prefix, email: prefix + '@test.invalid',
  role: 'admin', tenantRole: 'manager', isActive: true });
const req = (body: object) => new NextRequest('http://localhost/api/empleados/test', {
  method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' },
});
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const emp = (accrued = 10, hired = '2020-01-01') => prisma.empleado.create({ data: {
  tenantId, nombre: crypto.randomUUID(), apellido: 'QA', cargo: 'QA', salarioBases: 19200,
  fechaContratacion: new Date(hired + 'T00:00:00Z'), vacationDaysAccrued: accrued,
} });
const input = (employeeId: string, startDate = '2026-06-10', endDate = '2026-06-12') => ({ employeeId, startDate, endDate });
const createApi = (body: ReturnType<typeof input>) => createVacacionHandler(req(body), undefined, actor());
const approve = (id: string, status = 'approved') => updateVacacionHandler(req({ status }), ctx(id), actor());
const used = async (id: string) => (await prisma.empleado.findUniqueOrThrow({ where: { empleadoId: id } })).vacationDaysUsed;
const accruals = (id: string) => prisma.vacationAccrual.findMany({ where: { employeeId: id } });
const pending = (employeeId: string, startDate = '2026-06-10', endDate = '2026-06-12', daysRequested = 3) =>
  prisma.vacationRequest.create({ data: { employeeId, startDate: new Date(startDate), endDate: new Date(endDate), daysRequested } });

async function raceWithEmployeeHold<T, U>(id: string, first: () => Promise<T>, second: () => Promise<U>, table: string) {
  let a!: Promise<T>, b!: Promise<U>;
  await prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT "empleadoId" FROM "Empleado" WHERE "empleadoId" = ${id} FOR UPDATE`;
    a = first(); b = second();
    await vi.waitFor(async () => {
      const [rows] = await prisma.$queryRaw<Array<{ n: bigint }>>`
        SELECT count(*) AS n FROM pg_stat_activity WHERE datname = current_database()
        AND wait_event_type = 'Lock' AND (query LIKE ${'%INSERT INTO%"' + table + '"%'} OR query LIKE '%pg_advisory_xact_lock%')`;
      expect(Number(rows.n)).toBeGreaterThanOrEqual(2);
    }, { timeout: 5000, interval: 25 });
  }, { timeout: 15000 });
  return Promise.all([a, b]);
}

beforeAll(async () => {
  const [identity] = await prisma.$queryRaw<Array<{ databaseName: string; roleName: string; serverPort: number }>>`SELECT current_database() AS "databaseName", current_user AS "roleName", inet_server_port() AS "serverPort"`;
  assertDisposableDatabaseIdentity(identity, process.env);
  tenantId = (await prisma.tenant.create({ data: { nombre: prefix, slug: prefix } })).tenantId;
  userId = (await prisma.user.create({ data: { name: prefix, email: actor().email, password: 'synthetic-only' } })).userId;
  vi.mocked(getCurrentUser).mockImplementation(async () => actor());
});

describe('R28 vacation requests and ordinary state conservation', () => {
  it('171 web creates canonical pending; historical uppercase pending remains deletable', async () => {
    const employee = await emp();
    const result = await createVacacionAction(input(employee.empleadoId));
    expect(result.success).toBe(true);
    if (!result.success) throw new Error('fixture web request failed');
    expect(result.data?.status).toBe('pending');
    const legacy = await prisma.vacationRequest.update({ where: { requestId: result.data!.requestId }, data: { status: 'PENDING' } });
    expect((await deleteVacacionHandler(req({}), ctx(legacy.requestId), actor())).ok).toBe(true);
  });
  it.each(['web','api'] as const)('172 %s rejects reversed date range, accepts equal days', async path => {
    const e = await emp();
    const invalid = input(e.empleadoId, '2026-06-12', '2026-06-10');
    const rejected = path === 'web' ? (await createVacacionAction(invalid)).success : (await createApi(invalid)).ok;
    expect(rejected).toBe(false);
    expect(await prisma.vacationRequest.count({ where: { employeeId: e.empleadoId } })).toBe(0);
    const valid = input(e.empleadoId, '2026-06-12', '2026-06-12');
    expect(path === 'web' ? (await createVacacionAction(valid)).success : (await createApi(valid)).ok).toBe(true);
    expect((await prisma.vacationRequest.findFirstOrThrow({ where: { employeeId: e.empleadoId } })).daysRequested).toBe(1);
  });
  it('173 web honors six-month seniority', async () => {
    const e = await emp(10, '2026-03-01');
    expect((await createVacacionAction(input(e.empleadoId))).success).toBe(false);
    expect(await prisma.vacationRequest.count({ where: { employeeId: e.empleadoId } })).toBe(0);
  });
  it.each(['web','api'] as const)('174 %s rejects overlap with approved absence', async path => {
    const e = await emp();
    const first = await pending(e.empleadoId);
    expect((await approve(first.requestId)).ok).toBe(true);
    const next = input(e.empleadoId, '2026-06-11', '2026-06-14');
    expect(path === 'web' ? (await createVacacionAction(next)).success : (await createApi(next)).ok).toBe(false);
    expect(await prisma.vacationRequest.count({ where: { employeeId: e.empleadoId } })).toBe(1);
  });
  it('175 repeated approval is idempotent', async () => {
    const e = await emp();
    const row = await pending(e.empleadoId);
    expect((await approve(row.requestId)).ok).toBe(true);
    const first = await prisma.vacationRequest.findUniqueOrThrow({ where: { requestId: row.requestId } });
    expect((await approve(row.requestId)).ok).toBe(true);
    expect(await used(e.empleadoId)).toBe(3);
    const second = await prisma.vacationRequest.findUniqueOrThrow({ where: { requestId: row.requestId } });
    expect(second.approvedAt).toEqual(first.approvedAt);
  });
  it('175 terminal approved cannot reopen or reject without explicit reversal', async () => {
    const e = await emp();
    const row = await pending(e.empleadoId);
    expect((await approve(row.requestId)).ok).toBe(true);
    expect((await approve(row.requestId, 'rejected')).ok).toBe(false);
    expect(await used(e.empleadoId)).toBe(3);
    expect((await prisma.vacationRequest.findUniqueOrThrow({ where: { requestId: row.requestId } })).status).toBe('approved');
  });
  it('176 rechecks live balance between two distinct pending requests', async () => {
    const e = await emp(4);
    const a = await pending(e.empleadoId);
    const b = await pending(e.empleadoId, '2026-06-15', '2026-06-17');
    expect((await approve(a.requestId)).ok).toBe(true);
    expect((await approve(b.requestId)).ok).toBe(false);
    expect(await used(e.empleadoId)).toBe(3);
  });
  it('177 usage rolls back if approval status persistence fails', async () => {
    const e = await emp();
    const row = await pending(e.empleadoId);
    // Isolated QA trigger scoped to a unique synthetic row, removed even on failure.
    const tag = crypto.randomUUID().replaceAll('-', '');
    const fn = 'r28_approve_' + tag;
    await prisma.$executeRawUnsafe(`CREATE FUNCTION "${fn}"() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW."requestId" = '${row.requestId}' AND NEW."status" = 'approved' THEN RAISE EXCEPTION 'synthetic approval failure'; END IF; RETURN NEW; END $$`);
    await prisma.$executeRawUnsafe(`CREATE TRIGGER "${fn}" BEFORE UPDATE ON "VacationRequest" FOR EACH ROW EXECUTE FUNCTION "${fn}"()`);
    try {
      expect((await approve(row.requestId)).ok).toBe(false);
      expect(await used(e.empleadoId)).toBe(0);
      expect((await prisma.vacationRequest.findUniqueOrThrow({ where: { requestId: row.requestId } })).status).toBe('pending');
    } finally {
      await prisma.$executeRawUnsafe(`DROP TRIGGER "${fn}" ON "VacationRequest"`);
      await prisma.$executeRawUnsafe(`DROP FUNCTION "${fn}"()`);
    }
  });
});

describe('R28 accrual and attendance', () => {
  const service = () => new VacationAccrualService({ diasAnualesBase: 15, incrementoAnual: 0, diasMaximosPorAntiguedad: 0 });
  it('178 concurrent manual runs for same period leave one history row and one credit', async () => {
    const e = await emp(0);
    await raceWithEmployeeHold(e.empleadoId,
      () => service().calculateAccrualForEmployee(e.empleadoId, new Date('2026-06-30'), '2026-06'),
      () => service().calculateAccrualForEmployee(e.empleadoId, new Date('2026-06-30'), '2026-06'), 'VacationAccrual');
    expect(await accruals(e.empleadoId)).toHaveLength(1);
    expect((await prisma.empleado.findUniqueOrThrow({ where: { empleadoId: e.empleadoId } })).vacationDaysAccrued).toBe(1.25);
  });
  it('178 concurrent distinct periods preserve both fractional credits', async () => {
    const e = await emp(0);
    await Promise.all([service().calculateAccrualForEmployee(e.empleadoId, new Date('2026-06-30'), '2026-06'),
      service().calculateAccrualForEmployee(e.empleadoId, new Date('2026-07-31'), '2026-07')]);
    expect(await accruals(e.empleadoId)).toHaveLength(2);
    expect((await prisma.empleado.findUniqueOrThrow({ where: { empleadoId: e.empleadoId } })).vacationDaysAccrued).toBe(2.5);
  });
  it('178 history rolls back on employee balance failure and can retry', async () => {
    const e = await emp(0);
    const tag = crypto.randomUUID().replaceAll('-', '');
    const fn = 'r28_accrual_' + tag;
    await prisma.$executeRawUnsafe(`CREATE FUNCTION "${fn}"() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW."empleadoId" = '${e.empleadoId}' AND NEW."vacationDaysAccrued" <> OLD."vacationDaysAccrued" THEN RAISE EXCEPTION 'synthetic accrual failure'; END IF; RETURN NEW; END $$`);
    await prisma.$executeRawUnsafe(`CREATE TRIGGER "${fn}" BEFORE UPDATE ON "Empleado" FOR EACH ROW EXECUTE FUNCTION "${fn}"()`);
    try {
      await expect(service().calculateAccrualForEmployee(e.empleadoId, new Date('2026-06-30'), '2026-06')).rejects.toThrow();
      expect(await accruals(e.empleadoId)).toHaveLength(0);
    } finally {
      await prisma.$executeRawUnsafe(`DROP TRIGGER "${fn}" ON "Empleado"`);
      await prisma.$executeRawUnsafe(`DROP FUNCTION "${fn}"()`);
    }
    expect((await service().calculateAccrualForEmployee(e.empleadoId, new Date('2026-06-30'), '2026-06')).processed).toBe(true);
  });
  it('179 first two monthly periods do not double-count cumulative first-year tenure', async () => {
    const e = await emp(0, '2026-01-01');
    await service().calculateAccrualForEmployee(e.empleadoId, new Date('2026-02-01'), '2026-02');
    await service().calculateAccrualForEmployee(e.empleadoId, new Date('2026-03-01'), '2026-03');
    expect((await prisma.empleado.findUniqueOrThrow({ where: { empleadoId: e.empleadoId } })).vacationDaysAccrued).toBeCloseTo(2.5);
  });
  it('179 before hire cannot persist negative accrual', async () => {
    const e = await emp(0, '2026-07-01');
    await expect(service().calculateAccrualForEmployee(e.empleadoId, new Date('2026-01-01'), '2026-01')).rejects.toThrow();
    expect(await accruals(e.empleadoId)).toHaveLength(0);
  });
  it('180 rerun existing payroll with accrual flag completes missing history without duplicate payroll', async () => {
    const e = await emp(0);
    const body = { periodo: '2026-03', employeeIds: [e.empleadoId], includeVacationAccrual: false };
    expect((await calculateNominaAction(body)).success).toBe(true);
    expect((await calculateNominaHandler(req({ ...body, includeVacationAccrual: true }), undefined, actor())).ok).toBe(true);
    expect(await accruals(e.empleadoId)).toHaveLength(1);
    expect(await prisma.pagosalario.count({ where: { empleadoId: e.empleadoId, periodo: body.periodo } })).toBe(1);
  });
  it('181 simultaneous web/API checkin creates one daily attendance', async () => {
    const e = await emp();
    const body = { employeeId: e.empleadoId, action: 'checkin' as const };
    const outcomes = await raceWithEmployeeHold(e.empleadoId, () => registerAsistenciaAction(body),
      () => postAsistenciaHandler(req(body), undefined, actor()), 'Attendance');
    expect(outcomes[0].success || outcomes[1].ok).toBe(true);
    expect(await prisma.attendance.count({ where: { employeeId: e.empleadoId } })).toBe(1);
  });
  it.each(['web','api'] as const)('182 %s manual single-endpoint correction recalculates total hours', async path => {
    const e = await emp();
    const row = await prisma.attendance.create({ data: { employeeId: e.empleadoId, date: new Date('2026-06-10'), checkIn: new Date('2026-06-10T08:00Z'), checkOut: new Date('2026-06-10T16:00Z'), totalHours: 8 } });
    const body = { attendanceId: row.attendanceId, manualCheckIn: '2026-06-10T10:00:00Z' };
    expect(path === 'web' ? (await updateAsistenciaAction(body)).success : (await postAsistenciaHandler(req(body), undefined, actor())).ok).toBe(true);
    expect(Number((await prisma.attendance.findUniqueOrThrow({ where: { attendanceId: row.attendanceId } })).totalHours)).toBe(6);
  });
});
