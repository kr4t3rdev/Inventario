import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { prisma } from '@/lib/prisma';
import { withTestTenant } from '@/lib/db/tenant-context';
import type { AuthenticatedUser } from '@/lib/auth-middleware';
import { getCurrentUser } from '@/lib/server-actions/get-current-user';
import { assertDisposableDatabase, assertDisposableDatabaseIdentity } from '../../../../scripts/ci/disposable-database.mjs';
import { seedPlanContable, seedPlantillasGlobales } from '../services/seed-plan-contable';
import { emitirAjusteBancario } from '../services/capital-adjustment-posting-service';
import { reverseFormalEntries } from '../services/reversal-service';
import { generarAsientoCierre } from '../services/cierre-formal-service';
import { resolveClosingScope } from '../services/financial-ledger-closing-scope';
import { verificarCadenaAsientos } from '../services/verificador-hash-service';
import { TipoPeriodo } from '@/lib/services/periodo-contable-types';
import { PeriodoContableService } from '@/lib/services/periodo-contable-service';
import { reabrirPeriodoAction, aprobarPeriodoAction, integrarArqueosEnPeriodoAction } from '@/features/contabilidad/actions-periodos';
import { ensureCutoffPeriod } from '@/features/contabilidad/services/initialization-period';
import { guardAccountingWriteInTransaction } from '@/features/contabilidad/services/period-close-write-guard';

assertDisposableDatabase(process.env);
vi.mock('@/lib/server-actions/get-current-user');
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
let tenantId = '', userId = '';
const now = new Date();
const env = ['CONTABILIDAD_FORMAL_MODE', 'PERIODO_GUARD_ENABLED', 'PERIODO_CONTABLE_MODE'] as const;
const prev = Object.fromEntries(env.map(key => [key, process.env[key]]));
const actor = (overrides: Partial<AuthenticatedUser> = {}): AuthenticatedUser => ({
  tenantId, userId, name: 'R25 QA', email: userId + '@test.invalid', role: 'admin', tenantRole: 'manager', isActive: true,
  permissions: new Set(['financiero.contabilidad.acceder']), planFeatures: { contabilidad: true }, ...overrides,
});
const scoped = <T>(fn: () => Promise<T>) => withTestTenant(tenantId, fn);
const period = (tipo: 'DIARIO' | 'MENSUAL', estado: 'ABIERTO' | 'CERRADO' | 'APROBADO' | 'REABIERTO' = 'ABIERTO', periodoPadreId?: string) =>
  prisma.periodoContable.create({ data: { tenantId, tipo, estado, periodoPadreId,
    fechaInicio: tipo === 'DIARIO' ? new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())) : new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)),
    fechaFin: tipo === 'DIARIO' ? new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()+1)-1) : new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth()+1,1)-1),
    cerradoPor: estado === 'CERRADO' ? 'otro-actor' : null,
  } });
async function formal() {
  process.env.CONTABILIDAD_FORMAL_MODE = 'enforce';
  await prisma.moneda.createMany({ data: [{ codigo: 'CUP', nombre: 'CUP', simbolo: 'CUP' }], skipDuplicates: true });
  await prisma.tenantAccountingPolicy.create({ data: { tenantId, functionalCurrencyCode: 'CUP', updatedBy: userId } });
  await scoped(() => prisma.$transaction(tx => seedPlanContable(tx, tenantId)));
  await seedPlantillasGlobales(prisma);
  await prisma.tenantLicense.create({ data: { tenantId, activa: true, expiracion: new Date(Date.now()+86400000), features: { 'contabilidad-formal': true } } });
}
const revenue = async (monto: number) => {
  const id = randomUUID();
  await scoped(() => prisma.$transaction(tx => emitirAjusteBancario(tx, { tenantId, userId }, {
    ajusteId: id, fecha: now, monto, moneda: 'CUP', descripcion: 'Ingreso QA', tipo: 'ingreso',
  })));
  return id;
};
const close = (periodoId: string) => scoped(() => prisma.$transaction(async tx => {
  await PeriodoContableService.cerrarPeriodo(periodoId, userId, undefined, true, tx);
  return generarAsientoCierre(tx, { tenantId, actorId: userId, periodoId });
}));
const saldoIngreso = async () => {
  const sums = await prisma.asientoLinea.aggregate({ where: { tenantId, cuenta: { tipo: 'INGRESO' } }, _sum: { debe: true, haber: true } });
  return Number(sums._sum.haber ?? 0) - Number(sums._sum.debe ?? 0);
};
beforeEach(async () => {
  process.env.CONTABILIDAD_FORMAL_MODE = 'off';
  process.env.PERIODO_GUARD_ENABLED = 'true';
  process.env.PERIODO_CONTABLE_MODE = 'enforce';
  const [identity] = await prisma.$queryRaw<Array<{ databaseName: string; roleName: string; serverPort: number }>>`
    SELECT current_database() AS "databaseName", current_user AS "roleName", inet_server_port() AS "serverPort"`;
  assertDisposableDatabaseIdentity(identity, process.env);
  const prefix = 'r25-closing-' + randomUUID();
  tenantId = (await prisma.tenant.create({ data: { nombre: prefix, slug: prefix } })).tenantId;
  userId = (await prisma.user.create({ data: { name: prefix, email: prefix+'@test.invalid', password: 'synthetic-fixture' } })).userId;
  vi.mocked(getCurrentUser).mockImplementation(async () => actor());
});
afterEach(() => {
  for (const key of env) { if (prev[key] === undefined) delete process.env[key]; else process.env[key] = prev[key]; }
});
describe('R25 cierre formal y gobernanza en PostgreSQL', () => {
  it('126 no transfiere resultado ficticio tras reversión íntegra en mismo período', async () => {
    await formal();
    const p = await period('MENSUAL');
    const origin = await revenue(100);
    await scoped(() => prisma.$transaction(tx => reverseFormalEntries(tx, { tenantId, userId }, [{ tipo: 'ajuste_bancario', id: origin }])));
    expect(await saldoIngreso()).toBe(0);
    const result = await close(p.periodoId);
    expect(result).toMatchObject({ estado: 'OMITIDO', motivo: 'RESULTADO_CERO_SIN_MOVIMIENTOS' });
    expect(await saldoIngreso()).toBe(0);
    expect(await prisma.asiento.count({ where: { tenantId, origenTipo: 'cierre_periodo' } })).toBe(0);
  });
  it('127 recierre de nuevo ciclo compensa sólo delta, conserva hash y reintento no duplica', async () => {
    await formal();
    const p = await period('MENSUAL');
    await revenue(100);
    const first = await close(p.periodoId);
    expect(await saldoIngreso()).toBe(0);
    const old = await prisma.asiento.findUniqueOrThrow({ where: { asientoId: first.asientoId! } });
    await scoped(() => PeriodoContableService.reabrirPeriodo(p.periodoId, userId, 'Corrección documentada de QA'));
    await revenue(50);
    const second = await close(p.periodoId);
    expect(second.estado).toBe('CONTABILIZADO');
    expect(second.asientoId).not.toBe(first.asientoId);
    expect(await saldoIngreso()).toBe(0);
    expect((await prisma.asiento.findUniqueOrThrow({ where: { asientoId: old.asientoId } })).hash).toBe(old.hash);
    expect(await scoped(() => resolveClosingScope({ tenantId }))).toEqual(expect.arrayContaining([first.asientoId, second.asientoId]));
    expect(await scoped(() => verificarCadenaAsientos(tenantId))).toMatchObject({ integro: true });
    const retry = await scoped(() => prisma.$transaction(tx => generarAsientoCierre(tx, { tenantId, actorId: userId, periodoId: p.periodoId })));
    expect(retry).toMatchObject({ estado: 'YA_EXISTENTE', asientoId: second.asientoId });
    expect(await prisma.asiento.count({ where: { tenantId, origenTipo: 'cierre_periodo' } })).toBe(2);
    await scoped(() => PeriodoContableService.reabrirPeriodo(p.periodoId, userId, 'Segunda corrección documentada'));
    await revenue(25);
    const outcomes = await Promise.allSettled([close(p.periodoId), close(p.periodoId)]);
    expect(outcomes.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    expect(await saldoIngreso()).toBe(0);
    expect(await prisma.asiento.count({ where: { tenantId, origenTipo: 'cierre_periodo' } })).toBe(3);
    expect(await scoped(() => verificarCadenaAsientos(tenantId))).toMatchObject({ integro: true });
  });
  it('128 impide reabrir hijo bajo padre aprobado y escritura por hijo', async () => {
    const parent = await period('MENSUAL', 'APROBADO');
    const child = await period('DIARIO', 'APROBADO', parent.periodoId);
    const reopening = await scoped(() => reabrirPeriodoAction({ periodoId: child.periodoId, motivo: 'Corrección documentada de QA' }));
    expect(reopening).toMatchObject({ success: false });
    expect((await prisma.periodoContable.findUniqueOrThrow({ where: { periodoId: child.periodoId } })).estado).toBe('APROBADO');
  });
  it('128 no permite abrir nuevo hijo en un intervalo de padre aprobado', async () => {
    await period('MENSUAL', 'APROBADO');
    const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    await expect(scoped(() => PeriodoContableService.abrirPeriodo({
      tenantId, tipo: TipoPeriodo.DIARIO, fechaInicio: start, fechaFin: new Date(start.getTime()+86399999),
    }, userId))).rejects.toMatchObject({ code: 'PERIODO_APROBADO' });
  });
  it('128 detecta hijo ya reabierto incluso sin relación explícita y bloquea cierre padre', async () => {
    const parent = await period('MENSUAL');
    await period('DIARIO', 'REABIERTO');
    await expect(scoped(() => PeriodoContableService.cerrarPeriodo(parent.periodoId, userId, undefined, true))).rejects.toMatchObject({ code: 'HIJOS_ABIERTOS' });
    expect((await prisma.periodoContable.findUniqueOrThrow({ where: { periodoId: parent.periodoId } })).estado).toBe('ABIERTO');
  });
  it('128 cuenta descendiente legacy del último día aunque padre use medianoche civil', async () => {
    const lastDay = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth()+1, 0));
    const parent = await prisma.periodoContable.create({ data: { tenantId, tipo: 'MENSUAL', estado: 'ABIERTO',
      fechaInicio: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)), fechaFin: lastDay } });
    await prisma.periodoContable.create({ data: { tenantId, tipo: 'DIARIO', estado: 'REABIERTO',
      fechaInicio: lastDay, fechaFin: new Date(lastDay.getTime()+86399999) } });
    await expect(scoped(() => PeriodoContableService.cerrarPeriodo(parent.periodoId, userId, undefined, true)))
      .rejects.toMatchObject({ code: 'HIJOS_ABIERTOS' });
  });
  it('128 guard transaccional rechaza inconsistencia histórica padre aprobado/hijo writable', async () => {
    const parent = await period('MENSUAL', 'APROBADO');
    await period('DIARIO', 'REABIERTO', parent.periodoId);
    await expect(scoped(() => prisma.$transaction(tx => guardAccountingWriteInTransaction({ tenantId, businessDate: now, actorId: userId, client: tx })))).rejects.toMatchObject({ code: expect.stringMatching(/^PERIODO/) });
  });
  it('128 arqueo cerrado no modifica evidencia de hijo histórico reabierto bajo padre aprobado', async () => {
    const parent = await period('MENSUAL', 'APROBADO');
    const child = await period('DIARIO', 'REABIERTO', parent.periodoId);
    await prisma.aperturaPeriodo.create({ data: { tenantId, periodoId: child.periodoId, detalleJson: { evidencia: 'intacta' } } });
    const pv = await prisma.puntoDeVenta.create({ data: { tenantId, nombre: 'R25 Caja', tipoCaja: 'PRINCIPAL' } });
    const turno = await prisma.turnoPuntoVenta.create({ data: {
      tenantId, puntoDeVentaId: pv.pvId, estado: 'CERRADO', fechaApertura: now, fechaCierre: now,
    } });
    const count = await prisma.arqueoCaja.create({ data: {
      tenantId, puntoDeVentaId: pv.pvId, turnoId: turno.id, createdAt: now, totalEfectivoCup: 100, esperadoEfectivoCup: 100,
    } });
    expect(await scoped(() => integrarArqueosEnPeriodoAction(child.periodoId))).toMatchObject({ success: false });
    expect((await prisma.arqueoCaja.findUniqueOrThrow({ where: { id: count.id } })).contabilizado).toBe(false);
    expect((await prisma.aperturaPeriodo.findUniqueOrThrow({ where: { periodoId: child.periodoId } })).detalleJson).toEqual({ evidencia: 'intacta' });
  });
  it('128 inicialización no reutiliza período mensual ABIERTO bajo anual APROBADO histórico', async () => {
    const parent = await prisma.periodoContable.create({ data: { tenantId, tipo: 'ANUAL', estado: 'APROBADO',
      fechaInicio: new Date(Date.UTC(now.getUTCFullYear(),0,1)), fechaFin: new Date(Date.UTC(now.getUTCFullYear()+1,0,1)-1) } });
    await period('MENSUAL', 'ABIERTO', parent.periodoId);
    await expect(scoped(() => prisma.$transaction(tx => ensureCutoffPeriod(tx, {
      tenantId, actor: userId, fechaCorte: now.toISOString().slice(0,10),
    })))).rejects.toMatchObject({ code: 'PERIODO_APROBADO' });
  });

  it.each(['reabrir','aprobar'] as const)('129 acción %s rechaza usuario con plan pero sin permiso', async operation => {
    const p = await period('MENSUAL', operation === 'reabrir' ? 'APROBADO' : 'CERRADO');
    vi.mocked(getCurrentUser).mockImplementation(async () => actor({ role: 'regularUser', tenantRole: 'dependiente', permissions: new Set() }));
    const result = await scoped(() => operation === 'reabrir'
      ? reabrirPeriodoAction({ periodoId: p.periodoId, motivo: 'Corrección documentada de QA' })
      : aprobarPeriodoAction({ periodoId: p.periodoId }));
    expect(result).toMatchObject({ success: false, error: { code: 'FORBIDDEN' } });
    expect((await prisma.periodoContable.findUniqueOrThrow({ where: { periodoId: p.periodoId } })).estado).toBe(p.estado);
  });
});
