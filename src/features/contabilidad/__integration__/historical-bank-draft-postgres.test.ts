import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { Prisma, type Prisma as PrismaTypes } from '@/generated/prisma/client';
import { createPrismaClient } from '@/lib/db/create-prisma-client';
import { assertDisposableDatabase, assertDisposableDatabaseIdentity } from '../../../../scripts/ci/disposable-database.mjs';

assertDisposableDatabase(process.env);
const harness = vi.hoisted(() => ({ transaction: undefined as unknown }));
vi.mock('@/lib/prisma', () => ({
  default: { $transaction: (fn: (tx: unknown) => unknown) => fn(harness.transaction) },
}));
import { createHistoricalBankDraft } from '../services/historical-bank-draft-service';
import type { AuthenticatedUser } from '@/lib/auth-middleware';

const prisma = createPrismaClient();

describe('borrador bancario histórico en PostgreSQL', { timeout: 30000 }, () => {
  beforeAll(async () => {
    const [identity] = await prisma.$queryRaw<Array<{ databaseName: string; roleName: string; serverPort: number }>>`
      SELECT current_database() AS "databaseName", current_user AS "roleName", inet_server_port() AS "serverPort"`;
    assertDisposableDatabaseIdentity(identity, process.env);
  });
  afterAll(async () => { await prisma.$disconnect(); });

  it('persiste una declaración aislada y evita cambios o borrado', async () => {
    const rollback = new Error('rollback intencional');
    await expect(prisma.$transaction(async (tx: PrismaTypes.TransactionClient) => {
      harness.transaction = tx;
      const suffix = crypto.randomUUID();
      const tenant = await tx.tenant.create({ data: { nombre: suffix, slug: suffix, contabilidadTimezone: 'UTC' } });
      const other = await tx.tenant.create({ data: { nombre: `${suffix}-otro`, slug: `${suffix}-otro`, contabilidadTimezone: 'UTC' } });
      const periodData = { tipo: 'MENSUAL' as const, estado: 'APROBADO' as const,
        fechaInicio: new Date('2026-01-01T00:00:00.000Z'), fechaFin: new Date('2026-01-31T23:59:59.999Z') };
      const period = await tx.periodoContable.create({ data: { ...periodData, tenantId: tenant.tenantId } });
      const otherPeriod = await tx.periodoContable.create({ data: { ...periodData, tenantId: other.tenantId } });
      const ledger = await tx.cuentaContable.create({ data: { tenantId: tenant.tenantId, codigo: suffix,
        nombre: 'Banco prueba', tipo: 'ACTIVO', naturaleza: 'DEUDORA', activa: true, aceptaMovimiento: true } });
      const bank = await tx.cuentaBancaria.create({ data: { tenantId: tenant.tenantId, numeroCuenta: suffix,
        nombreBanco: 'Banco prueba', tipoCuenta: 'CORRIENTE', moneda: 'CUP', cuentaContableInicialId: ledger.cuentaContableId,
        createdAt: new Date('2025-01-01T00:00:00.000Z') } });
      await tx.tenantAccountingPolicy.create({ data: { tenantId: tenant.tenantId, functionalCurrencyCode: 'CUP', updatedBy: 'test' } });
      const user: AuthenticatedUser = { userId: 'actor', name: 'Actor de prueba', email: 'actor@example.test',
        role: 'regularUser', isActive: true, tenantId: tenant.tenantId, tenantRole: 'manager',
        permissions: new Set(['financiero.apertura.aprobar']) };
      const input = { periodId: period.periodoId, zone: 'UTC', reason: 'Reconstrucción histórica', evidence: {
        tenantId: tenant.tenantId, accountId: bank.cuentaId, cutoff: '2026-02-01T00:00:00.000Z',
        currency: 'CUP', amount: '123.45', sources: [{ name: 'Extracto', sha256: 'a'.repeat(64) }],
        limitation: 'Sin verificación bancaria independiente',
      } };
      await expect(createHistoricalBankDraft(user, { ...input, periodId: otherPeriod.periodoId })).rejects.toThrow();
      await expect(createHistoricalBankDraft({ ...user, permissions: new Set<string>() }, input)).rejects.toThrow();
      const result = await createHistoricalBankDraft(user, input);
      const rows = await tx.$queryRaw<Array<{ tenantId: string; periodoOrigenId: string; estadoInicial: string; evidencia: any }>>`
        SELECT "tenantId", "periodoOrigenId", "estadoInicial", "evidencia"
        FROM "expedientes_recuperacion_bancaria" WHERE "expedienteId" = ${result.id}`;
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ tenantId: tenant.tenantId, periodoOrigenId: period.periodoId, estadoInicial: 'PENDIENTE' });
      expect(result.evidence.status).toBe('DECLARADO');
      expect(JSON.stringify(rows[0].evidencia)).toContain('a'.repeat(64));
      for (const sql of [
        Prisma.sql`UPDATE "expedientes_recuperacion_bancaria" SET "motivo" = 'cambio' WHERE "expedienteId" = ${result.id}`,
        Prisma.sql`DELETE FROM "expedientes_recuperacion_bancaria" WHERE "expedienteId" = ${result.id}`,
      ]) {
        await tx.$executeRawUnsafe('SAVEPOINT test_inmutable');
        await expect(tx.$executeRaw(sql)).rejects.toThrow('inmutable');
        await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT test_inmutable');
        await tx.$executeRawUnsafe('RELEASE SAVEPOINT test_inmutable');
      }
      throw rollback;
    }, { timeout: 20000 })).rejects.toBe(rollback);
  });
});
