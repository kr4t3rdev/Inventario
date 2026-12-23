import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '@/generated/prisma/client';
import { assertDisposableDatabase, assertDisposableDatabaseIdentity } from '../../../../scripts/ci/disposable-database.mjs';
import { buildScopedClient } from '@/lib/db/scoped-prisma';
import { runWithTenantContext } from '@/lib/db/tenant-context';
import { retenerEventoLealtad } from '../services/outbox-lealtad';
import { crearEventoLealtad } from '../services/evento-lealtad';
import { simularEventoRetenido } from '../services/outbox-simulacion';

assertDisposableDatabase(process.env);
const tenantId = crypto.randomUUID();
const ajeno = crypto.randomUUID();
const input = {
  tipo: 'COMPRA_COMPLETADA', tenantId, clienteId: 'cliente-test',
  referenciaId: 'venta-test', datos: { totalCentavos: 45000 },
  ahora: new Date('2026-12-01T00:00:00Z'),
} as const;
let db: PrismaClient;
let scoped: PrismaClient;
let verified = false;

beforeAll(async () => {
  const { createPrismaClient } = await import('@/lib/db/create-prisma-client');
  db = createPrismaClient();
  const [identity] = await db.$queryRaw<Array<{ databaseName: string; roleName: string; serverPort: number }>>`
    SELECT current_database() AS "databaseName", current_user AS "roleName", inet_server_port() AS "serverPort"`;
  assertDisposableDatabaseIdentity(identity, process.env);
  verified = true;
  await db.tenant.createMany({ data: [tenantId, ajeno].map((id) => ({ tenantId: id, nombre: 'Outbox test' })) });
  vi.stubEnv('TENANT_ISOLATION_MODE', 'enforce');
  scoped = buildScopedClient(db);
});
afterAll(async () => {
  vi.unstubAllEnvs();
  try {
    if (verified) {
      await db.eventoLealtadOutbox.deleteMany({ where: { tenantId: { in: [tenantId, ajeno] } } });
      await db.tenant.deleteMany({ where: { tenantId: { in: [tenantId, ajeno] } } });
    }
  } finally { await db?.$disconnect(); }
});

describe('outbox CRM PostgreSQL desechable', () => {
  it('no existe fuera del commit y un rollback revierte evento y cambio de negocio', async () => {
    const rollback = { ...input, referenciaId: 'rollback-test' };
    await expect(runWithTenantContext(tenantId, () => scoped.$transaction(async (tx) => {
      await tx.tenant.update({ where: { tenantId }, data: { nombre: 'Modificado' } });
      expect(await retenerEventoLealtad(tx, rollback)).toBe(true);
      expect(await db.eventoLealtadOutbox.count({ where: { tenantId } })).toBe(0);
      throw new Error('rollback sintético');
    }, { timeout: 15_000 }))).rejects.toThrow('rollback sintético');
    expect(await db.eventoLealtadOutbox.count({ where: { tenantId } })).toBe(0);
    expect(await db.tenant.findUnique({ where: { tenantId } })).toMatchObject({ nombre: 'Outbox test' });
  });

  it('dos transacciones concurrentes retienen una sola fila sin pérdida ni sobreescritura', async () => {
    const crear = () => runWithTenantContext(tenantId, () => scoped.$transaction(
      (tx) => retenerEventoLealtad(tx, input), { timeout: 15_000 },
    ));
    expect((await Promise.all([crear(), crear()])).sort()).toEqual([false, true]);
    const filas = await db.eventoLealtadOutbox.findMany({ where: { tenantId } });
    expect(filas).toHaveLength(1);
    expect(filas[0]).toMatchObject({
      id: crearEventoLealtad(input).id, tenantId, estado: 'RETENIDO', datos: input.datos,
      ocurridoEn: input.ahora,
    });
    await expect(runWithTenantContext(tenantId, () => scoped.$transaction((tx) =>
      retenerEventoLealtad(tx, { ...input, datos: { totalCentavos: 1 } }),
    ))).rejects.toThrow('en conflicto');
    expect(await db.eventoLealtadOutbox.findMany({ where: { tenantId } })).toEqual(filas);
    await expect(db.eventoLealtadOutbox.create({
      data: { ...filas[0], id: 'otra-identidad', datos: input.datos },
    })).rejects.toMatchObject({ code: 'P2002' });
  });

  it('separa referencias iguales por tenant y exige contexto correcto', async () => {
    await expect(runWithTenantContext(ajeno, () => scoped.$transaction(
      (tx) => retenerEventoLealtad(tx, input),
    ))).rejects.toThrow('Contexto de tenant');
    expect(await runWithTenantContext(ajeno, async () => await scoped.eventoLealtadOutbox.count())).toBe(0);
    expect(await runWithTenantContext(ajeno, () => scoped.$transaction(
      (tx) => retenerEventoLealtad(tx, { ...input, tenantId: ajeno }),
    ))).toBe(true);
    expect(await runWithTenantContext(ajeno, async () => await scoped.eventoLealtadOutbox.count())).toBe(1);
    expect(await db.eventoLealtadOutbox.count({ where: { tenantId } })).toBe(1);
  });

  it('simula sin red, rollback y dos llamadas concurrentes conservan un único resultado', async () => {
    const evento = { ...input, referenciaId: 'simulacion-test' };
    const id = crearEventoLealtad(evento).id;
    await runWithTenantContext(tenantId, () => scoped.$transaction((tx) =>
      retenerEventoLealtad(tx, evento)));
    const primeraFecha = new Date('2026-12-02T00:00:00Z');
    const segundaFecha = new Date('2026-12-03T00:00:00Z');
    const leer = () => db.eventoLealtadOutbox.findFirstOrThrow({ where: { tenantId, id } });
    await expect(runWithTenantContext(tenantId, () => scoped.$transaction(async (tx) => {
      expect(await simularEventoRetenido(tx, { tenantId, id, ahora: primeraFecha })).toBe(true);
      expect(await leer()).toMatchObject({ estado: 'RETENIDO', simuladoEn: null });
      throw new Error('rollback simulado');
    }, { timeout: 15_000 }))).rejects.toThrow('rollback simulado');
    expect(await leer()).toMatchObject({ estado: 'RETENIDO', simuladoEn: null });

    const red = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('No permitido'));
    try {
      const simular = (ahora: Date) => runWithTenantContext(tenantId, () => scoped.$transaction(
        (tx) => simularEventoRetenido(tx, { tenantId, id, ahora }), { timeout: 15_000 },
      ));
      expect((await Promise.all([simular(primeraFecha), simular(segundaFecha)])).sort())
        .toEqual([false, true]);
      const fila = await leer();
      expect(fila).toMatchObject({ estado: 'SIMULADO', destinoSimulado: 'SIMULADOR_LOCAL' });
      expect([primeraFecha.getTime(), segundaFecha.getTime()]).toContain(fila.simuladoEn?.getTime());
      expect(await simular(new Date())).toBe(false);
      expect(await leer()).toEqual(fila);
      await expect(runWithTenantContext(ajeno, () => scoped.$transaction(
        (tx) => simularEventoRetenido(tx, { tenantId: ajeno, id, ahora: primeraFecha }),
      ))).rejects.toThrow();
      expect(red).not.toHaveBeenCalled();
    } finally { red.mockRestore(); }
  });

  it('la base rechaza entrega real, destino externo y estado simulado incompleto', async () => {
    const evento = { ...input, referenciaId: 'simulacion-check' };
    const id = crearEventoLealtad(evento).id;
    await runWithTenantContext(tenantId, () => scoped.$transaction((tx) =>
      retenerEventoLealtad(tx, evento)));
    const where = { tenantId_id: { tenantId, id } };
    for (const data of [{ estado: 'ENVIADO' }, { estado: 'SIMULADO' },
      { estado: 'SIMULADO', simuladoEn: new Date(), destinoSimulado: 'https://example.invalid' }]) {
      await expect(db.eventoLealtadOutbox.update({ where, data })).rejects.toThrow();
    }
    expect(await db.eventoLealtadOutbox.findUnique({ where })).toMatchObject({
      estado: 'RETENIDO', simuladoEn: null, destinoSimulado: null,
    });
  });

});
