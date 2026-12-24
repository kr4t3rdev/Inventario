import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { prisma } from '@/lib/prisma';
import { withTestTenant } from '@/lib/db/tenant-context';
import type { AuthenticatedUser } from '@/lib/auth-middleware';
import { seedPlanContable, seedPlantillasGlobales } from '@/features/contabilidad-formal/services/seed-plan-contable';
import { recolectarCandidatos } from '@/features/contabilidad-formal/services/replay-source-collector';
import { assertDisposableDatabase, assertDisposableDatabaseIdentity } from '../../../../../scripts/ci/disposable-database.mjs';
import { AccountingCashOperationsMutationService as writer } from '../accounting-cash-operations-mutation-service';

assertDisposableDatabase(process.env);
vi.mock('@/lib/services/audit-log-service', () => ({ AuditLogService: { logStrict: vi.fn(async () => null) } }));
const suffix = randomUUID().replaceAll('-', ''), tenantId = 'r23_fx_' + suffix, userId = 'r23_user_' + suffix;
let clientId = '', vendorId = '', cupId = '', usdId = '';
const originalMode = process.env.CONTABILIDAD_FORMAL_MODE;
const now = new Date();
const user: AuthenticatedUser = { userId, name: suffix, email: userId + '@test.local', role: 'admin', isActive: true, tenantId, tenantRole: 'manager', planFeatures: { 'prestamos-cash': true, 'deudas-cash': true, contabilidad: true } };
const scoped = <T>(fn: () => Promise<T>) => withTestTenant(tenantId, fn);
type Kind = 'loan' | 'debt';

const create = (kind: Kind, moneda = 'CUP', note?: string) => {
  const common = { montoCapital: 100, moneda, tasaInteres: 0, tasaInteresMoratorio: 0, cuentaBancariaId: moneda === 'CUP' ? cupId : usdId, observaciones: note, idempotencyKey: randomUUID() };
  return scoped(async () => kind === 'loan' ? writer.createCashLoan({ user, operationDate: now, input: { ...common, clienteId: clientId, tasaCambioAlCrear: moneda === 'USD' ? 24 : undefined } }) : writer.createCashDebt({ user, operationDate: now, input: { ...common, proveedorId: vendorId, tasaCambio: moneda === 'USD' ? 24 : undefined } }));
};
beforeAll(async () => {
  const [identity] = await prisma.$queryRaw<Array<{ databaseName: string; roleName: string; serverPort: number }>>`SELECT current_database() AS "databaseName", current_user AS "roleName", inet_server_port() AS "serverPort"`;
  assertDisposableDatabaseIdentity(identity, process.env);
  process.env.CONTABILIDAD_FORMAL_MODE = 'enforce';
  await prisma.tenant.create({ data: { tenantId, nombre: suffix, slug: suffix } });
  await prisma.user.create({ data: { userId, name: suffix, email: user.email, password: 'synthetic-only' } });
  await prisma.moneda.createMany({ data: [{ codigo: 'CUP', nombre: 'CUP', simbolo: 'CUP' }, { codigo: 'USD', nombre: 'USD', simbolo: 'USD' }], skipDuplicates: true });
  await scoped(async () => {
    await prisma.periodoContable.create({ data: { tenantId, tipo: 'MENSUAL', estado: 'ABIERTO', fechaInicio: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)), fechaFin: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0, 23, 59, 59, 999)) } });
    await prisma.tenantAccountingPolicy.create({ data: { tenantId, functionalCurrencyCode: 'CUP', updatedBy: userId } });
    await prisma.$transaction(tx => seedPlanContable(tx as never, tenantId));
    await seedPlantillasGlobales(prisma as never);
    await prisma.tenantLicense.create({ data: { tenantId, activa: true, expiracion: new Date(Date.now() + 86400000), features: { 'contabilidad-formal': true } } });
    clientId = (await prisma.cliente.create({ data: { tenantId, nombre: suffix } })).clienteId;
    vendorId = (await prisma.vendor.create({ data: { tenantId, nombre: suffix } })).vendorId;
    cupId = (await prisma.cuentaBancaria.create({ data: { tenantId, nombreBanco: suffix, numeroCuenta: suffix, tipoCuenta: 'CORRIENTE', moneda: 'CUP', saldo: 10000 } })).cuentaId;
    usdId = (await prisma.cuentaBancaria.create({ data: { tenantId, nombreBanco: suffix, numeroCuenta: suffix + 'usd', tipoCuenta: 'CORRIENTE', moneda: 'USD', saldo: 10000 } })).cuentaId;
    await prisma.tipoPago.create({ data: { tenantId, nombre: "Transferencia", requiereCuenta: true, isActive: true } });
  });
});
afterAll(() => { if (originalMode === undefined) delete process.env.CONTABILIDAD_FORMAL_MODE; else process.env.CONTABILIDAD_FORMAL_MODE = originalMode; });

describe('R23 cash replay and FX', () => {
  it.each(['loan','debt'] as const)('105 %s reproduce descripción de nuevos desembolsos sin notas o con texto histórico literal', async kind => {
    const defaultOld = kind === 'loan' ? 'Desembolso de préstamo cash para cliente ' + clientId : 'Desembolso de deuda cash para proveedor ' + vendorId;
    for (const note of [undefined, 'Nota específica QA', defaultOld]) {
      const created = await create(kind, 'CUP', note);
      const origenTipo = kind === 'loan' ? 'prestamo_cash' : 'deuda_cash';
      const original = await prisma.asiento.findFirstOrThrow({ where: { tenantId, origenTipo, origenId: created.id } });
      const rows = await scoped(() => recolectarCandidatos(tenantId));
      const candidate = rows.find(row => row.origenTipo === origenTipo && row.origenId === created.id);
      expect(candidate?.causaOmision).toBeUndefined();
      expect(candidate?.evento.descripcion).toBe(original.descripcion);
      expect(Number(candidate?.evento.montoFuncional)).toBe(100);
    }
  });
});
