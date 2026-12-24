import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '@/lib/prisma';
import { withTestTenant } from '@/lib/db/tenant-context';
import { assertDisposableDatabase, assertDisposableDatabaseIdentity } from '../../../../scripts/ci/disposable-database.mjs';
import { seedPlanContable, seedPlantillasGlobales } from '../services/seed-plan-contable';
import { emitirAjusteBancario } from '../services/capital-adjustment-posting-service';
import { generarAsientoCierre } from '../services/cierre-formal-service';
import { PeriodoContableService } from '@/lib/services/periodo-contable-service';

assertDisposableDatabase(process.env);
const env = ['CONTABILIDAD_FORMAL_MODE', 'PERIODO_GUARD_ENABLED', 'PERIODO_CONTABLE_MODE'] as const;
const previous = Object.fromEntries(env.map(key => [key, process.env[key]]));
let tenantId: string, userId: string;
const originalDate = new Date('2025-10-31T12:00:00.000Z');
const civilEnd = new Date('2025-10-31T23:59:59.999Z');

beforeEach(async () => {
  const [identity] = await prisma.$queryRaw<Array<{ databaseName: string; roleName: string; serverPort: number }>>`
    SELECT current_database() AS "databaseName", current_user AS "roleName", inet_server_port() AS "serverPort"`;
  assertDisposableDatabaseIdentity(identity, process.env);
  process.env.CONTABILIDAD_FORMAL_MODE = 'enforce';
  process.env.PERIODO_GUARD_ENABLED = 'true';
  process.env.PERIODO_CONTABLE_MODE = 'enforce';
  const prefix = 'r31-cierre-' + randomUUID();
  tenantId = (await prisma.tenant.create({ data: { nombre: prefix, slug: prefix } })).tenantId;
  userId = (await prisma.user.create({ data: { name: prefix, email: prefix + '@test.invalid', password: 'synthetic-fixture' } })).userId;
});
afterEach(() => {
  for (const key of env) {
    if (previous[key] === undefined) delete process.env[key];
    else process.env[key] = previous[key];
  }
});

async function closeRevenue(currency: 'CUP' | 'USD', fechaFin: Date, approval = new Date('2025-11-01T09:00:00.000Z')) {
  await prisma.moneda.createMany({ data: [{ codigo: currency, nombre: currency, simbolo: currency }], skipDuplicates: true });
  await prisma.tenantAccountingPolicy.create({ data: { tenantId, functionalCurrencyCode: currency, updatedBy: userId } });
  await withTestTenant(tenantId, () => prisma.$transaction(tx => seedPlanContable(tx, tenantId)));
  await seedPlantillasGlobales(prisma);
  await prisma.tenantLicense.create({ data: { tenantId, activa: true, expiracion: new Date(Date.now() + 86400000), features: { 'contabilidad-formal': true } } });
  const period = await prisma.periodoContable.create({ data: {
    tenantId, tipo: 'MENSUAL', estado: 'ABIERTO', fechaInicio: new Date('2025-10-01T00:00:00.000Z'), fechaFin,
  } });
  const ajusteId = randomUUID();
  await withTestTenant(tenantId, () => prisma.$transaction(tx => emitirAjusteBancario(tx, { tenantId, userId }, {
    ajusteId, fecha: originalDate, monto: 100, moneda: currency, descripcion: 'Ingreso QA', tipo: 'ingreso',
  })));
  const source = await prisma.asiento.findFirstOrThrow({ where: { tenantId, origenTipo: 'ajuste_bancario', origenId: ajusteId } });
  expect(source.periodoId).toBe(period.periodoId);
  expect(source.fecha).toEqual(originalDate);
  const result = await withTestTenant(tenantId, () => prisma.$transaction(async tx => {
    await PeriodoContableService.cerrarPeriodo(period.periodoId, userId, undefined, true, tx);
    return generarAsientoCierre(tx, { tenantId, actorId: userId, periodoId: period.periodoId, fecha: approval });
  }));
  expect(result.estado).toBe('CONTABILIZADO');
  const closure = await prisma.asiento.findUniqueOrThrow({ where: { asientoId: result.asientoId! }, include: { lineas: true } });
  const income = await prisma.asientoLinea.aggregate({ where: { tenantId, cuenta: { tipo: 'INGRESO' } }, _sum: { debe: true, haber: true } });
  expect(income._sum.debe?.eq(income._sum.haber!)).toBe(true);
  expect(closure.lineas).toHaveLength(2);
  expect(closure.lineas.reduce((total, line) => total + Number(line.debe), 0)).toBe(100);
  expect(closure.lineas.reduce((total, line) => total + Number(line.haber), 0)).toBe(100);
  expect((await prisma.asiento.findUniqueOrThrow({ where: { asientoId: source.asientoId } })).hash).toBe(source.hash);
  return closure;
}

describe('R31 cierre formal funcional y civil en PostgreSQL', () => {
  it('227 conserva el importe documental en moneda funcional USD en ambas líneas', async () => {
    const closure = await closeRevenue('USD', civilEnd);
    for (const line of closure.lineas) {
      expect(line.monedaOriginal).toBe('USD');
      expect(line.montoOriginal.eq(100)).toBe(true);
      expect(line.tasaCambio).toBeNull();
    }
  });
  it('228 cierre histórico a medianoche incluye cronológicamente el ingreso del día final', async () => {
    const closure = await closeRevenue('CUP', new Date('2025-10-31T00:00:00.000Z'));
    expect(closure.fecha).toEqual(civilEnd);
    expect(closure.fecha.getTime()).toBeGreaterThan(originalDate.getTime());
  });
  it('228 respeta un corte exacto intradía aprobado más tarde el mismo día', async () => {
    const cutoff = new Date('2025-10-31T16:30:00.123Z');
    const closure = await closeRevenue('CUP', cutoff, new Date('2025-10-31T18:00:00.000Z'));
    expect(closure.fecha).toEqual(cutoff);
  });
  it('control CUP con fin civil moderno conserva la fecha y moneda documental', async () => {
    const closure = await closeRevenue('CUP', civilEnd);
    expect(closure.fecha).toEqual(civilEnd);
    expect(closure.lineas.every(line => line.monedaOriginal === 'CUP')).toBe(true);
  });
});
