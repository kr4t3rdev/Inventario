import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { assertDisposableDatabase, assertDisposableDatabaseIdentity } from '../../../../scripts/ci/disposable-database.mjs';
import { prisma } from '@/lib/prisma';
import { withTestTenant } from '@/lib/db/tenant-context';
import { getCurrentUser } from '@/lib/server-actions/get-current-user';
import { authenticateUser, type AuthenticatedUser } from '@/lib/auth-middleware';
import { AccountingReconciliationService } from '../services/accounting-reconciliation-service';
import { reconciliarServicioAction } from '../actions-reconciliacion';
import { POST as mobilePost } from '@/app/api/mobile/v1/accounting/reconciliation/services/route';

assertDisposableDatabase(process.env);
vi.mock('@/lib/server-actions/get-current-user');
vi.mock('@/lib/auth-middleware', async original => ({ ...await original<typeof import('@/lib/auth-middleware')>(), authenticateUser: vi.fn() }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/services/audit-log-service', () => ({ AuditLogService: { log: vi.fn(async () => null) } }));
let tenantId = '', userId = '';
const actor = (): AuthenticatedUser => ({ tenantId, userId, name: 'Fixture', email: 'fixture@test.invalid',
  role: 'regularUser', tenantRole: 'manager', isActive: true, planFeatures: { servicios: true, contabilidad: true },
  permissions: new Set(['financiero.conciliaciones.gestionar']),
});
const inTenant = <T>(cb: () => Promise<T>) => withTestTenant(tenantId, cb);
const fecha = '2098-08-15T12:00:00.000Z';
beforeEach(async () => {
  const [identity] = await prisma.$queryRaw<Array<{ databaseName: string; roleName: string; serverPort: number }>>`
    SELECT current_database() AS "databaseName", current_user AS "roleName", inet_server_port() AS "serverPort"`;
  assertDisposableDatabaseIdentity(identity, process.env);
  const prefix = 'r20-service-' + randomUUID();
  tenantId = (await prisma.tenant.create({ data: { nombre: prefix, slug: prefix } })).tenantId;
  userId = (await prisma.user.create({ data: { name: prefix, email: prefix + '@test.invalid', password: 'fixture' } })).userId;
  await prisma.periodoContable.create({ data: { tenantId, tipo: 'MENSUAL', estado: 'ABIERTO',
    fechaInicio: new Date('2098-08-01T00:00:00Z'), fechaFin: new Date('2098-08-31T23:59:59Z') } });
  vi.mocked(getCurrentUser).mockImplementation(async () => actor());
  vi.mocked(authenticateUser).mockImplementation(async () => ({ user: actor() }));
});
async function sale(total: number, moneda = 'CUP') {
  const s = await prisma.servicios.create({ data: { tenantId, nombre: randomUUID(), descripcion: 'Fixture', precio: total, moneda } });
  return (await prisma.ventaServicios.create({ data: { tenantId, servicioId: s.servicioId, cantidad: 1, total, moneda, reconciliado: false } })).ventaServicioId;
}
async function account(moneda = 'CUP', accountActive = true, paymentActive = true, bound?: string) {
  const { cuentaId } = await prisma.cuentaBancaria.create({ data: { tenantId, nombreBanco: 'Fixture', numeroCuenta: randomUUID(),
    tipoCuenta: 'CORRIENTE', moneda, isActive: accountActive, saldo: 0 } });
  const { tipoId: tipoPagoId } = await prisma.tipoPago.create({ data: { tenantId, nombre: randomUUID(), isActive: paymentActive, cuentaDefecto: bound ?? cuentaId } });
  return { cuentaId, tipoPagoId };
}
type Input = Parameters<typeof AccountingReconciliationService.reconcileService>[0]['input'];
const payload = (ventaServicioId: string, ids: { cuentaId: string; tipoPagoId: string }, monto: number, moneda?: string, tasaCambio?: number): Input =>
  ({ ventaServicioId, distribuciones: [{...ids, monto, moneda, tasaCambio }], fechaReconciliacion: fecha });
const direct = (input: Input, user = actor()) => inTenant(() => AccountingReconciliationService.reconcileService({ input, user }));
const web = (input: Input) => inTenant(() => reconciliarServicioAction(input));
const mobile = (input: Input) => inTenant(() => mobilePost(new Request('http://localhost/api/mobile/v1/accounting/reconciliation/services', {
  method: 'POST', body: JSON.stringify(input), headers: { 'Content-Type': 'application/json' },
})));
async function untouched(ventaServicioId: string, cuentaId: string) {
  expect(await prisma.ventaServicios.findUniqueOrThrow({ where: { ventaServicioId } })).toMatchObject({ reconciliado: false });
  expect(await prisma.reconciliacionServicio.count({ where: { tenantId, ventaServicioId } })).toBe(0);
  expect(Number((await prisma.cuentaBancaria.findUniqueOrThrow({ where: { cuentaId } })).saldo)).toBe(0);
}
describe('R20 service reconciliation', () => {
  it('79 rejects USD nominal matching CUP debt, not its currency value', async () => {
    const id = await sale(500), bank = await account('USD');
    await expect(direct(payload(id, bank, 500, 'USD', 25))).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    await untouched(id, bank.cuentaId);
  });
  it('79 accepts exact functional amount split between CUP and USD', async () => {
    const id = await sale(500), cash = await account(), usd = await account('USD');
    await expect(direct({ ventaServicioId: id, fechaReconciliacion: fecha, distribuciones: [
      { ...cash, monto: 250, moneda: 'CUP' }, { ...usd, monto: 10, moneda: 'USD', tasaCambio: 25 },
    ] })).resolves.toMatchObject({ reconciliado: true, distribuciones: 2 });
  });
  it('80 foreign document payment persists FX evidence and date on mobile route', async () => {
    const id = await sale(500, 'USD'), bank = await account('USD');
    const response = await mobile(payload(id, bank, 500, 'USD', 25));
    expect(response.status).toBe(200);
    const row = await prisma.reconciliacionServicio.findFirstOrThrow({ where: { tenantId, ventaServicioId: id } });
    expect(Number(row.montoConvertido)).toBe(12500);
    expect(row.rateEffectiveAt?.toISOString()).toBe(fecha);
    expect(row.fxEvidenceFingerprint).toBeTruthy();
  });
  it('80 web rejects absent FX rate before financial effects', async () => {
    const id = await sale(500, 'USD'), bank = await account('USD');
    expect(await web(payload(id, bank, 500, 'USD'))).toMatchObject({ success: false, error: { code: 'VALIDATION_ERROR' } });
    await untouched(id, bank.cuentaId);
  });
  it('81 bank functional currency receives converted, not nominal units', async () => {
    const id = await sale(100, 'USD'), bank = await account('CUP');
    await direct(payload(id, bank, 100, 'USD', 25));
    const row = await prisma.reconciliacionServicio.findFirstOrThrow({ where: { tenantId, ventaServicioId: id } });
    expect(Number((await prisma.cuentaBancaria.findUniqueOrThrow({ where: { cuentaId: bank.cuentaId } })).saldo)).toBe(2500);
    expect(row.efectosBancarios).toEqual([{ cuentaId: bank.cuentaId, moneda: 'CUP', delta: '2500' }]);
  });
  it('81 rejects cross foreign currencies without account conversion evidence', async () => {
    const id = await sale(100, 'USD'), bank = await account('EUR');
    await expect(direct(payload(id, bank, 100, 'USD', 25))).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    await untouched(id, bank.cuentaId);
  });
  it.each([[false,true],[true,false]])('82 rejects inactive account/payment (%s,%s)', async (a,p) => {
    const id = await sale(500), bank = await account('CUP', a, p);
    await expect(direct(payload(id, bank, 500))).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await untouched(id, bank.cuentaId);
  });
  it('82 rejects inconsistent default account for required payment type', async () => {
    const id = await sale(500), other = await account(), bank = await account('CUP', true, true, other.cuentaId);
    await expect(direct(payload(id, bank, 500))).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    await untouched(id, bank.cuentaId);
  });
  it('83 web read-only actor cannot collect a service', async () => {
    const id = await sale(500), bank = await account();
    vi.mocked(getCurrentUser).mockResolvedValueOnce({ ...actor(), permissions: new Set(['financiero.contabilidad.acceder']) });
    expect(await web(payload(id, bank, 500))).toMatchObject({ success: false, error: { code: 'FORBIDDEN' } });
    await untouched(id, bank.cuentaId);
  });
  it('83 direct writer enforces permission independent of transport', async () => {
    const id = await sale(500), bank = await account();
    await expect(direct(payload(id, bank, 500), { ...actor(), permissions: new Set() })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await untouched(id, bank.cuentaId);
  });
});
