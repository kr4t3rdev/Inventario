import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Prisma } from '@/generated/prisma/client';
import { assertDisposableDatabase, assertDisposableDatabaseIdentity } from '../../../../scripts/ci/disposable-database.mjs';
import { prisma } from '@/lib/prisma';

assertDisposableDatabase(process.env);

/** @description Verifica un rechazo SQL sin abortar la transacción de prueba. */
async function expectRejected(tx: Prisma.TransactionClient, query: Prisma.Sql, message: string) {
  await tx.$executeRawUnsafe('SAVEPOINT prueba_rechazo');
  try {
    await expect(tx.$executeRaw(query)).rejects.toThrow(message);
  } finally {
    await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT prueba_rechazo');
    await tx.$executeRawUnsafe('RELEASE SAVEPOINT prueba_rechazo');
  }
}

describe('expediente bancario histórico — restricciones PostgreSQL', { timeout: 30000 }, () => {
  beforeAll(async () => {
    const [identity] = await prisma.$queryRaw<Array<{ databaseName: string; roleName: string; serverPort: number }>>`
      SELECT current_database() AS "databaseName", current_user AS "roleName", inet_server_port() AS "serverPort"
    `;
    assertDisposableDatabaseIdentity(identity, process.env);
  });

  afterAll(async () => { await prisma.$disconnect(); });

  it('protege alcance, fechas y decisiones inmutables y permite aprobación y revocación', async () => {
    const rollback = new Error('rollback intencional de fixtures');
    await expect(prisma.$transaction(async (tx) => {
      const suffix = crypto.randomUUID();
      const tenant = await tx.tenant.create({ data: { nombre: suffix, slug: suffix } });
      const other = await tx.tenant.create({ data: { nombre: `${suffix}-otro`, slug: `${suffix}-otro` } });
      const bank = await tx.cuentaBancaria.create({ data: {
        tenantId: tenant.tenantId, nombreBanco: 'Banco prueba', numeroCuenta: suffix, tipoCuenta: 'CORRIENTE',
      } });
      const account = await tx.cuentaContable.create({ data: {
        tenantId: tenant.tenantId, codigo: suffix, nombre: 'Banco', tipo: 'ACTIVO', naturaleza: 'DEUDORA',
      } });
      const period = await tx.periodoContable.create({ data: { tenantId: tenant.tenantId, tipo: 'MENSUAL', estado: 'APROBADO', fechaInicio: new Date('2026-11-01T00:00:00Z'), fechaFin: new Date('2026-11-30T23:59:59Z') } });
      const otherPeriod = await tx.periodoContable.create({ data: { tenantId: other.tenantId, tipo: 'MENSUAL', estado: 'APROBADO', fechaInicio: new Date('2026-11-01T00:00:00Z'), fechaFin: new Date('2026-11-30T23:59:59Z') } });
      const id = crypto.randomUUID();
      const insert = (tenantId: string, expedienteId: string, periodId = period.periodoId) => Prisma.sql`
        INSERT INTO "expedientes_recuperacion_bancaria"
          ("expedienteId", "tenantId", "cuentaId", "cuentaContableId", "periodoOrigenId", "moneda", "corteExclusivo",
           "zonaContable", "saldoPropuesto", "evidencia", "hashFuentes", "versionCalculo", "motivo",
           "limitaciones", "creadoPor", "creadoAt")
        VALUES (${expedienteId}, ${tenantId}, ${bank.cuentaId}, ${account.cuentaContableId}, ${periodId}, 'CUP',
          '2026-12-01T00:00:00Z', 'America/Havana', 99899, '{}'::jsonb, ${'a'.repeat(64)},
          '1', 'Revisión', 'Sin auditoría física anterior', 'autor', '2000-01-01')`;
      await expectRejected(tx, insert(other.tenantId, crypto.randomUUID()), 'foreign key');
      await expectRejected(tx, insert(tenant.tenantId, crypto.randomUUID(), otherPeriod.periodoId), 'foreign key');
      await tx.$executeRaw(insert(tenant.tenantId, id));
      const [created] = await tx.$queryRaw<Array<{ creadoAt: Date }>>`
        SELECT "creadoAt" FROM "expedientes_recuperacion_bancaria" WHERE "expedienteId" = ${id}`;
      expect(created.creadoAt.getTime()).toBeGreaterThan(Date.now() - 60_000);
      const event = (eventId: string, type: string, hash: string | null = null) => Prisma.sql`
        INSERT INTO "eventos_recuperacion_bancaria"
          ("eventoId", "tenantId", "expedienteId", "tipo", "actorId", "motivo", "hashEstado", "registradoAt")
        VALUES (${eventId}, ${tenant.tenantId}, ${id}, ${type}, 'revisor', 'Motivo', ${hash}, '2000-01-01')`;
      await expectRejected(tx, event(crypto.randomUUID(), 'REVOCACION'), 'sin aprobación');
      await expectRejected(tx, Prisma.sql`UPDATE "expedientes_recuperacion_bancaria" SET "motivo" = 'cambio' WHERE "expedienteId" = ${id}`, 'inmutable');
      await tx.$executeRaw(event(crypto.randomUUID(), 'APROBACION', 'b'.repeat(64)));
      await tx.$executeRaw(event(crypto.randomUUID(), 'REVOCACION'));
      const events = await tx.$queryRaw<Array<{ tipo: string; registradoAt: Date; secuencia: bigint }>>`
        SELECT "tipo", "registradoAt", "secuencia" FROM "eventos_recuperacion_bancaria" WHERE "expedienteId" = ${id} ORDER BY "secuencia"`;
      expect(events.map((item) => item.tipo)).toEqual(['APROBACION', 'REVOCACION']);
      expect(events[1].secuencia).toBeGreaterThan(events[0].secuencia);
      expect(events[1].registradoAt.getTime()).toBeGreaterThanOrEqual(events[0].registradoAt.getTime());
      expect(events.every((item) => item.registradoAt.getTime() > Date.now() - 60_000)).toBe(true);
      await expectRejected(tx, event(crypto.randomUUID(), 'APROBACION', 'b'.repeat(64)), '23505');
      await expectRejected(tx, Prisma.sql`DELETE FROM "eventos_recuperacion_bancaria" WHERE "expedienteId" = ${id}`, 'inmutable');
      await expectRejected(tx, Prisma.sql`TRUNCATE "eventos_recuperacion_bancaria"`, 'inmutable');
      throw rollback;
    }, { timeout: 20000 })).rejects.toBe(rollback);
  });
});

it('ordena eventos concurrentes después de adquirir el lock', { timeout: 30000 }, async () => {
  const { Client } = await import('pg');
  const { readFile } = await import('node:fs/promises');
  const schema = `prueba_rec_${crypto.randomUUID().replaceAll('-', '')}`;
  const admin = new Client({ connectionString: process.env.DATABASE_URL });
  const approver = new Client({ connectionString: process.env.DATABASE_URL });
  const revoker = new Client({ connectionString: process.env.DATABASE_URL });
  await Promise.all([admin.connect(), approver.connect(), revoker.connect()]);
  let schemaCreated = false;
  try {
    const identity = await admin.query('SELECT current_database() AS "databaseName", current_user AS "roleName", inet_server_port() AS "serverPort"');
    assertDisposableDatabaseIdentity(identity.rows[0], process.env);
    await admin.query(`CREATE SCHEMA "${schema}"`);
    schemaCreated = true;
    await Promise.all([admin, approver, revoker].map((client) => client.query(`SET search_path TO "${schema}"`)));
    await admin.query(`CREATE TABLE "tenants" ("tenantId" text PRIMARY KEY);
      CREATE TABLE "CuentaBancaria" ("cuentaId" text PRIMARY KEY, "tenantId" text NOT NULL);
      CREATE TABLE "cuentas_contables" ("cuentaContableId" text PRIMARY KEY, "tenantId" text NOT NULL, UNIQUE ("tenantId", "cuentaContableId"));
      CREATE TABLE "periodos_contables" ("periodoId" text PRIMARY KEY, "tenantId" text NOT NULL, UNIQUE ("tenantId", "periodoId"));`);
    const migration = await readFile('prisma/migrations/20261206000000_expediente_recuperacion_bancaria/migration.sql', 'utf8');
    await admin.query(migration);
    await admin.query(`INSERT INTO "tenants" VALUES ('t'); INSERT INTO "CuentaBancaria" VALUES ('b','t');
      INSERT INTO "cuentas_contables" VALUES ('c','t'); INSERT INTO "periodos_contables" VALUES ('p','t');
      INSERT INTO "expedientes_recuperacion_bancaria" ("expedienteId", "tenantId", "cuentaId", "cuentaContableId", "periodoOrigenId", "moneda", "corteExclusivo", "zonaContable", "saldoPropuesto", "evidencia", "hashFuentes", "versionCalculo", "motivo", "limitaciones", "creadoPor")
      VALUES ('e','t','b','c','p','CUP',now(),'America/Havana',1,'{}',repeat('a',64),'1','motivo','sin auditoría física','autor')`);
    await approver.query('BEGIN');
    await approver.query('SELECT 1 FROM "expedientes_recuperacion_bancaria" WHERE "expedienteId" = $1 FOR UPDATE', ['e']);
    const revokerPID = await revoker.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
    const pendingRevocation = revoker.query(`INSERT INTO "eventos_recuperacion_bancaria"
      ("eventoId", "tenantId", "expedienteId", "tipo", "actorId", "motivo") VALUES ('r','t','e','REVOCACION','revisor','motivo')`);
    // Confirmar que la segunda conexión está esperando el lock antes de aprobar.
    let waiting = false;
    for (let attempt = 0; attempt < 100 && !waiting; attempt++) {
      const result = await admin.query('SELECT wait_event_type = $1 AS waiting FROM pg_stat_activity WHERE pid = $2', ['Lock', revokerPID.rows[0].pid]);
      waiting = result.rows[0]?.waiting === true;
      if (!waiting) await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(waiting).toBe(true);
    await approver.query(`INSERT INTO "eventos_recuperacion_bancaria"
      ("eventoId", "tenantId", "expedienteId", "tipo", "actorId", "motivo", "hashEstado")
      VALUES ('a','t','e','APROBACION','revisor','motivo',repeat('b',64))`);
    await approver.query('COMMIT');
    await pendingRevocation;
    const result = await admin.query('SELECT "tipo", "secuencia", "registradoAt" FROM "eventos_recuperacion_bancaria" ORDER BY "secuencia"');
    expect(result.rows.map((row) => row.tipo)).toEqual(['APROBACION', 'REVOCACION']);
    expect(BigInt(result.rows[1].secuencia)).toBeGreaterThan(BigInt(result.rows[0].secuencia));
    expect(result.rows[1].registradoAt.getTime()).toBeGreaterThanOrEqual(result.rows[0].registradoAt.getTime());
  } finally {
    await approver.query('ROLLBACK').catch(() => undefined);
    await Promise.all([approver.end(), revoker.end()]);
    if (schemaCreated) await admin.query(`DROP SCHEMA "${schema}" CASCADE`);
    await admin.end();
  }
});
