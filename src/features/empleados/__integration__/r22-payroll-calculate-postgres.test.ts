import { randomUUID } from 'node:crypto';
import { NextRequest } from 'next/server';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { prisma } from '@/lib/prisma';
import { getCurrentUser } from '@/lib/server-actions/get-current-user';
import type { AuthenticatedUser } from '@/lib/auth-middleware';
import { calculateNominaAction } from '../actions';
import { calculateNominaHandler, updateNominaHandler } from '../api/nomina';
import { assertDisposableDatabase, assertDisposableDatabaseIdentity } from '../../../../scripts/ci/disposable-database.mjs';

assertDisposableDatabase(process.env);
vi.mock('@/lib/server-actions/get-current-user');
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
const prefix = `r22-calculate-${randomUUID()}`;
let tenantId = '', userId = '';
const actor = (): AuthenticatedUser => ({ userId, tenantId, name: prefix,
  email: `${prefix}@test.invalid`, role: 'admin', tenantRole: 'manager', isActive: true });
const request = (body: object) => new NextRequest('http://localhost/api/empleados/nomina', {
  method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' },
});
const input = (periodo: string, employeeIds: string[], includeVacationAccrual = false) => ({
  periodo, employeeIds, includeVacationAccrual, forceRecalculate: false,
});
const createEmployee = async () => (await prisma.empleado.create({ data: {
  tenantId, nombre: randomUUID(), apellido: 'R22', cargo: 'Empleado', salarioBases: 19200,
  fechaContratacion: new Date('2020-01-01T00:00:00.000Z'),
} })).empleadoId;
const rows = (periodo: string) => prisma.pagosalario.findMany({ where: { tenantId, periodo } });
const mobile = (body: object) => calculateNominaHandler(request(body), undefined, actor());

beforeAll(async () => {
  const [identity] = await prisma.$queryRaw<Array<{ databaseName: string; roleName: string; serverPort: number }>>`
    SELECT current_database() AS "databaseName", current_user AS "roleName", inet_server_port() AS "serverPort"`;
  assertDisposableDatabaseIdentity(identity, process.env);
  tenantId = (await prisma.tenant.create({ data: { nombre: prefix, slug: prefix } })).tenantId;
  userId = (await prisma.user.create({ data: { name: prefix, email: actor().email, password: 'synthetic-only' } })).userId;
  vi.mocked(getCurrentUser).mockImplementation(async () => actor());
});

describe('R22 generación de nómina en PostgreSQL aislado', () => {
  it('#94 una generación automática web/móvil concurrente conserva un solo salario y acumulación', async () => {
    const id = await createEmployee(), periodo = '2026-01';
    let web!: ReturnType<typeof calculateNominaAction>, api!: ReturnType<typeof mobile>;
    // Se retiene la fila referenciada antes de INSERT; dos solicitudes alcanzan la barrera SQL.
    await prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT "empleadoId" FROM "Empleado" WHERE "empleadoId" = ${id} FOR UPDATE`;
      web = calculateNominaAction(input(periodo, [id], true));
      api = mobile(input(periodo, [id], true));
      for (let attempt = 0; attempt < 240; attempt++) {
        const [waiting] = await prisma.$queryRaw<Array<{ n: bigint }>>`
          SELECT count(*) AS n FROM pg_stat_activity WHERE datname = current_database()
            AND wait_event_type = 'Lock' AND (query LIKE '%INSERT INTO%"Pagosalario"%' OR query LIKE '%pg_advisory_xact_lock%')`;
        if (Number(waiting.n) >= 2) return;
        await new Promise(resolve => setTimeout(resolve, 25));
      }
      throw new Error('No se alcanzó barrera PostgreSQL para las dos generaciones');
    }, { timeout: 15_000 });
    expect((await web).success).toBe(true);
    expect((await api).ok).toBe(true);
    expect(await rows(periodo)).toHaveLength(1);
    expect(await prisma.vacationAccrual.count({ where: { employeeId: id, periodo, procesado: true } })).toBe(1);
  });

  it('#95 puede completar otro subconjunto sin recrear ni devolver el empleado anterior', async () => {
    const a = await createEmployee(), b = await createEmployee(), periodo = '2026-02';
    expect((await calculateNominaAction(input(periodo, [a]))).success).toBe(true);
    const initial = (await rows(periodo))[0];
    const response = await mobile(input(periodo, [b]));
    expect(response.ok).toBe(true);
    expect((await response.json()).payrolls.map((p: { empleadoId: string }) => p.empleadoId)).toEqual([b]);
    const persisted = await rows(periodo);
    expect(persisted.map(p => p.empleadoId).sort()).toEqual([a, b].sort());
    expect(persisted.find(p => p.empleadoId === a)?.pgId).toBe(initial.pgId);
    const retry = await calculateNominaAction(input(periodo, [a, b]));
    expect(retry.success && retry.data?.payrolls).toHaveLength(2);
    expect(await rows(periodo)).toHaveLength(2);
  });

  it('#95 recupera un fallo parcial sin duplicar nómina ni borrar complementos existentes', async () => {
    const a = await createEmployee(), b = await createEmployee(), periodo = '2026-05';
    // Int32 válido en Empleado, pero el bruto (salario + vacaciones) desborda Pagosalario.
    await prisma.empleado.update({ where: { empleadoId: b }, data: { salarioBases: 2147483647 } });
    const first = await calculateNominaAction(input(periodo, [a, b]));
    expect(first.success).toBe(true);
    expect((await rows(periodo)).map(p => p.empleadoId)).toEqual([a]);
    const [original] = await rows(periodo);
    const complement = await prisma.pagosalario.create({ data: { tenantId, empleadoId: a, periodo, salario: 100 } });
    await prisma.empleado.update({ where: { empleadoId: b }, data: { salarioBases: 19200 } });
    const response = await mobile(input(periodo, [a, b]));
    expect(response.ok).toBe(true);
    expect((await response.json()).payrolls).toHaveLength(3);
    const persisted = await rows(periodo);
    expect(persisted.map(p => p.pgId)).toEqual(expect.arrayContaining([original.pgId, complement.pgId]));
    expect(persisted.filter(p => p.empleadoId === b)).toHaveLength(1);
  });

  it('#96 generación por API aplica exactamente tarifa y horas mensuales configuradas', async () => {
    const id = await createEmployee(), periodo = '2026-03';
    await prisma.nominaConfig.upsert({ where: { tenantId }, update: { tarifaHoraExtra: 2, horasMensualesEstandar: 160 }, create: { tenantId, tarifaHoraExtra: 2, horasMensualesEstandar: 160 } });
    await prisma.attendance.create({ data: { employeeId: id, date: new Date('2026-03-10T12:00:00Z'), totalHours: 12 } });
    const response = await mobile(input(periodo, [id]));
    expect(response.ok).toBe(true);
    const [row] = await rows(periodo);
    expect(row.horasExtrasHoras).toBe(4);
    expect(row.montoHorasExtras).toBe(960);
    expect(row.observaciones).toContain('4 h × 2 = $960');
  });

  it('#96 contabiliza las horas del último día completo del período en web y API', async () => {
    const a = await createEmployee(), b = await createEmployee(), periodo = '2026-06';
    await prisma.nominaConfig.upsert({ where: { tenantId }, update: { tarifaHoraExtra: 2, horasMensualesEstandar: 160 }, create: { tenantId, tarifaHoraExtra: 2, horasMensualesEstandar: 160 } });
    for (const id of [a, b]) {
      await prisma.attendance.create({ data: { employeeId: id, date: new Date(2026, 5, 30, 12), totalHours: 12 } });
      await prisma.attendance.create({ data: { employeeId: id, date: new Date(2026, 6, 1, 0), totalHours: 14 } });
    }
    expect((await calculateNominaAction(input(periodo, [a]))).success).toBe(true);
    expect((await mobile(input(periodo, [b]))).ok).toBe(true);
    const salaries = await rows(periodo);
    expect(salaries.map(row => row.montoHorasExtras)).toEqual([960, 960]);
  });

  it('#96 edición por API conserva la tarifa configurada', async () => {
    const id = await createEmployee(), periodo = '2026-04';
    await prisma.nominaConfig.upsert({ where: { tenantId }, update: { tarifaHoraExtra: 2, horasMensualesEstandar: 160 }, create: { tenantId, tarifaHoraExtra: 2, horasMensualesEstandar: 160 } });
    const payroll = await prisma.pagosalario.create({ data: { tenantId, empleadoId: id, periodo, salario: 19200 } });
    const response = await updateNominaHandler(request({ horasExtras: 4 }), { params: Promise.resolve({ id: payroll.pgId }) }, actor());
    expect(response.ok).toBe(true);
    expect((await rows(periodo))[0].montoHorasExtras).toBe(960);
  });
});
