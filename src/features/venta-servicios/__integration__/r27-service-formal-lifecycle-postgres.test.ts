import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { prisma } from '@/lib/prisma';
import { withTestTenant } from '@/lib/db/tenant-context';
import { getCurrentUser } from '@/lib/server-actions/get-current-user';
import { seedPlanContable, seedPlantillasGlobales } from '@/features/contabilidad-formal/services/seed-plan-contable';
import { createVentaServicioAction, updateVentaServicioAction, deleteVentaServicioAction } from '../actions';
import { assertDisposableDatabase, assertDisposableDatabaseIdentity } from '../../../../scripts/ci/disposable-database.mjs';
import type { AuthenticatedUser } from '@/lib/auth-middleware';

assertDisposableDatabase(process.env);
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/server-actions/get-current-user');
const tenantId = 'r27_services_' + crypto.randomUUID();
const userId = 'r27_user_' + crypto.randomUUID();
const user = { tenantId, userId, role: 'admin', tenantRole: 'manager', name: 'QA synthetic',
  email: userId + '@test.local', isActive: true,
  planFeatures: { servicios: true, 'cuentas-cobrar': true, 'contabilidad-formal': true },
} as AuthenticatedUser;
let serviceId = '', clienteId = '';
const previous = process.env.CONTABILIDAD_FORMAL_MODE;
const scoped = <T>(fn: () => Promise<T>) => withTestTenant(tenantId, fn);
beforeAll(async () => {
  const [identity] = await prisma.$queryRaw<Array<{ databaseName: string; roleName: string; serverPort: number }>>`SELECT current_database() AS "databaseName", current_user AS "roleName", inet_server_port() AS "serverPort"`;
  assertDisposableDatabaseIdentity(identity, process.env);
  process.env.CONTABILIDAD_FORMAL_MODE = 'enforce';
  await prisma.tenant.create({ data: { tenantId, nombre: tenantId, slug: tenantId } });
  await prisma.user.create({ data: { userId, name: user.name, email: user.email, password: 'synthetic' } });
  vi.mocked(getCurrentUser).mockResolvedValue(user);
  await prisma.moneda.createMany({ data: [{ codigo: "CUP", nombre: "CUP", simbolo: "CUP" }], skipDuplicates: true });
  await scoped(async () => {
    const now = new Date();
    await prisma.periodoContable.create({ data: { tenantId, tipo: 'MENSUAL', estado: 'ABIERTO',
      fechaInicio: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)),
      fechaFin: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0, 23, 59, 59)) } });
    await prisma.tenantAccountingPolicy.create({ data: { tenantId, functionalCurrencyCode: 'CUP', updatedBy: userId } });
    await prisma.$transaction(tx => seedPlanContable(tx, tenantId));
    await seedPlantillasGlobales(prisma);
    await prisma.tenantLicense.create({ data: { tenantId, activa: true, expiracion: new Date(Date.now() + 86400000), features: { 'contabilidad-formal': true } } });
    serviceId = (await prisma.servicios.create({ data: { tenantId, nombre: tenantId, descripcion: tenantId, precio: 100, moneda: 'CUP' } })).servicioId;
    clienteId = (await prisma.cliente.create({ data: { tenantId, nombre: tenantId } })).clienteId;
  });
});
afterAll(async () => {
  if (previous === undefined) delete process.env.CONTABILIDAD_FORMAL_MODE;
  else process.env.CONTABILIDAD_FORMAL_MODE = previous;
  await prisma.$disconnect();
});
async function sale(credit = false) {
  const response = await createVentaServicioAction({ servicioId: serviceId, cantidad: 1, clienteId, condicionPago: credit ? 'CREDITO' : 'CONTADO' });
  expect(response.success, JSON.stringify(response)).toBe(true);
  if (!response.success || !('ventaServicio' in response.data)) throw new Error('Fixture missing sale');
  return response.data.ventaServicio.ventaServicioId;
}
describe('R27 service sale formal lifecycle', () => {
  it('151 blocks quantity edits with existing accounting recognition in either rollout mode; accepts notes', async () => {
    const id = await sale(true);
    const asiento = await prisma.asiento.findFirstOrThrow({ where: { tenantId, origenTipo: 'venta_servicio', origenId: id } });
    expect(await updateVentaServicioAction({ ventaServicioId: id, cantidad: 2 })).toMatchObject({ success: false, error: { code: "VENTA_SERVICIO_CONTABILIZADA" } });
    process.env.CONTABILIDAD_FORMAL_MODE = 'off';
    try {
      expect(await updateVentaServicioAction({ ventaServicioId: id, cantidad: 2 })).toMatchObject({ success: false, error: { code: "VENTA_SERVICIO_CONTABILIZADA" } });
      expect(await updateVentaServicioAction({ ventaServicioId: id, observaciones: 'Nota QA' })).toMatchObject({ success: true });
    } finally { process.env.CONTABILIDAD_FORMAL_MODE = 'enforce'; }
    expect(await prisma.ventaServicios.findUniqueOrThrow({ where: { ventaServicioId: id } })).toMatchObject({ total: 100, cantidad: 1, observaciones: 'Nota QA' });
    expect(Number((await prisma.cuentaPorCobrar.findFirstOrThrow({ where: { ventaServicioId: id } })).montoDeuda)).toBe(100);
    expect(await prisma.asiento.findUniqueOrThrow({ where: { asientoId: asiento.asientoId } })).toEqual(asiento);
  });
  it('152 blocks deleting an uncollected recognized cash sale in both modes', async () => {
    const id = await sale();
    const asiento = await prisma.asiento.findFirstOrThrow({ where: { tenantId, origenTipo: 'venta_servicio', origenId: id } });
    expect(await deleteVentaServicioAction(id)).toMatchObject({ success: false, error: { code: "VENTA_SERVICIO_CONTABILIZADA" } });
    process.env.CONTABILIDAD_FORMAL_MODE = 'off';
    try { expect(await deleteVentaServicioAction(id)).toMatchObject({ success: false, error: { code: "VENTA_SERVICIO_CONTABILIZADA" } }); }
    finally { process.env.CONTABILIDAD_FORMAL_MODE = 'enforce'; }
    expect(await prisma.ventaServicios.findUniqueOrThrow({ where: { ventaServicioId: id } })).toMatchObject({ total: 100 });
    expect(await prisma.asiento.findUniqueOrThrow({ where: { asientoId: asiento.asientoId } })).toEqual(asiento);
  });
  it('unrecognized ordinary cash sale retains quantity edits and deletion', async () => {
    process.env.CONTABILIDAD_FORMAL_MODE = 'off';
    try {
      const id = await sale();
      expect(await updateVentaServicioAction({ ventaServicioId: id, cantidad: 2 })).toMatchObject({ success: true });
      expect(await prisma.asiento.count({ where: { tenantId, origenId: id } })).toBe(0);
      expect(await deleteVentaServicioAction(id)).toMatchObject({ success: true });
      expect(await prisma.ventaServicios.findUnique({ where: { ventaServicioId: id } })).toBeNull();
    } finally { process.env.CONTABILIDAD_FORMAL_MODE = 'enforce'; }
  });
});
