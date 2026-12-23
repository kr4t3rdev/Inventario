import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { prisma } from '@/lib/prisma';
import { withTestTenant } from '@/lib/db/tenant-context';
import type { EstadoVenta, EstadoDevolucion } from '@/generated/prisma/client';
import { assertDisposableDatabase, assertDisposableDatabaseIdentity } from '../../../../scripts/ci/disposable-database.mjs';
import { leerDistribucionRFM } from '../services/rfm-read';
import { ejecutarJobAnalyticsNocturno } from '../jobs/analytics-nightly-job';

assertDisposableDatabase(process.env);
const tenants = [crypto.randomUUID(), crypto.randomUUID()];
const previousMode = process.env.TENANT_ISOLATION_MODE;
let verified = false;

async function fixture(tenantId: string) {
  return withTestTenant(tenantId, async () => {
    await prisma.tenant.create({ data: { tenantId, nombre: 'Analytics test' } });
    const pv = await prisma.puntoDeVenta.create({ data: { tenantId, nombre: 'Caja test' } });
    const c = await prisma.cliente.create({ data: { tenantId, nombre: 'Cliente test', cantidadCompras: 99, totalComprado: 999999 } });
    return { tenantId, pvId: pv.pvId, clienteId: c.clienteId };
  });
}
type Fixture = Awaited<ReturnType<typeof fixture>>;
function vender(f: Fixture, total: number, fecha: string, estado: EstadoVenta = 'ENTREGADA', deletedAt?: Date) {
  return withTestTenant(f.tenantId, async () => await prisma.venta.create({
    data: { tenantId: f.tenantId, puntoDeVentaId: f.pvId, clienteId: f.clienteId, cantidad: 1, total,
      createdAt: new Date(fecha), estado, deletedAt },
  }));
}
function devolver(tenantId: string, ventaId: string, total: number, estado: EstadoDevolucion = 'REGISTRADA') {
  return withTestTenant(tenantId, async () => await prisma.devolucionVenta.create({ data: {
    tenantId, ventaId, estado, total, subtotal: total, descuento: 0, createdById: 'analytics-test',
    createdAt: new Date('2026-12-10T12:00:00Z'),
  } }));
}
const ejecutar = (tenantId: string) => withTestTenant(tenantId, () => ejecutarJobAnalyticsNocturno({ tenantId }));
const leer = (f: Fixture) => withTestTenant(f.tenantId, async () => await prisma.clienteAnalytics.findUniqueOrThrow({
  where: { clienteId: f.clienteId, tenantId: f.tenantId },
}));
const cohortes = (tenantId: string) => withTestTenant(tenantId, async () => await prisma.cohorteAnalytics.findMany({
  where: { tenantId },
}));

describe('métricas reales por tenant en PostgreSQL desechable', () => {
  beforeAll(async () => {
    const identity = await prisma.$queryRaw<Array<{ databaseName: string; roleName: string; serverPort: number }>>`
      SELECT current_database() AS "databaseName", current_user AS "roleName", inet_server_port() AS "serverPort"`;
    assertDisposableDatabaseIdentity(identity[0], process.env);
    verified = true;
    process.env.TENANT_ISOLATION_MODE = 'enforce';
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-12T12:00:00Z'));
  });

  afterAll(async () => {
    vi.useRealTimers();
    try {
      if (verified) {
        for (const tenantId of tenants) await withTestTenant(tenantId, async () => {
          await prisma.devolucionVenta.deleteMany({ where: { tenantId } });
          await prisma.cohorteAnalytics.deleteMany({ where: { tenantId } });
          await prisma.basketAnalysis.deleteMany({ where: { tenantId } });
          await prisma.clienteAnalytics.deleteMany({ where: { tenantId } });
        });
        for (const tenantId of tenants) await withTestTenant(tenantId, async () => {
          await prisma.venta.deleteMany({ where: { tenantId } });
          await prisma.cliente.deleteMany({ where: { tenantId } });
          await prisma.puntoDeVenta.deleteMany({ where: { tenantId } });
          await prisma.tenant.delete({ where: { tenantId } });
        });
      }
    } finally {
      if (previousMode === undefined) delete process.env.TENANT_ISOLATION_MODE;
      else process.env.TENANT_ISOLATION_MODE = previousMode;
      await prisma.$disconnect();
    }
  });

  it('usa netos y fechas, deduplica cohortes, elimina métricas obsoletas sin afectar otro tenant', async () => {
    const [a, b] = await Promise.all(tenants.map(fixture));
    const primera = await vender(a, 10000, '2025-12-12T12:00:00Z');
    const segunda = await vender(a, 20000, '2026-12-07T12:00:00Z', 'FACTURADA');
    const full = await vender(a, 5000, '2026-12-08T12:00:00Z');
    await devolver(a.tenantId, primera.ventaId, 2000);
    await devolver(a.tenantId, primera.ventaId, 1000, 'ANULADA');
    await devolver(b.tenantId, primera.ventaId, 5000); // dato histórico cruzado
    await devolver(a.tenantId, full.ventaId, 5000);
    await vender(a, 100000, '2026-12-09T12:00:00Z', 'PEDIDO');
    await vender(a, 100000, '2026-12-09T12:00:00Z', 'ANULADA');
    await vender(a, 100000, '2026-12-09T12:00:00Z', 'ENTREGADA', new Date());
    await vender(b, 40000, '2025-12-15T12:00:00Z');
    await withTestTenant(a.tenantId, async () => await prisma.cohorteAnalytics.createMany({ data: [
      { tenantId: a.tenantId, periodo: '2025-Q4', canalAdquisicion: null, totalClientes: 99 },
      { tenantId: a.tenantId, periodo: '2025-Q4', canalAdquisicion: null, totalClientes: 88 },
    ] }));

    expect(await ejecutar(b.tenantId)).toMatchObject({ errores: [], clientesActualizados: 1, cohortesActualizadas: 1 });
    const fotoB = await leer(b);
    const cohorteB = await cohortes(b.tenantId);
    expect(fotoB.totalGastado).toBe(40000);
    for (let i = 0; i < 2; i++) {
      expect(await ejecutar(a.tenantId)).toMatchObject({ errores: [], clientesActualizados: 1, cohortesActualizadas: 1 });
      expect(await leer(a)).toMatchObject({ totalCompras: 2, totalGastado: 28000, ticketPromedio: 14000,
        clv: 70, clvProyectado: 70, diasDesdeUltima: 5, cohorteAdquisicion: '2025-Q4',
        repeatPurchaseRate: 0.5, probabilidadChurn: 0.05 });
      expect(await cohortes(a.tenantId)).toEqual([expect.objectContaining({
        periodo: '2025-Q4', canalAdquisicion: 'TODOS', totalClientes: 1, ltvPromedio: 280, aovPromedio: 140,
      })]);
    }
    expect(await withTestTenant(a.tenantId, () => leerDistribucionRFM(a.tenantId))).toEqual([{ segmento: 'Regular', count: 1 }]);
    expect(await withTestTenant(b.tenantId, () => leerDistribucionRFM(b.tenantId))).toEqual([{ segmento: 'Lost', count: 1 }]);
    await withTestTenant(a.tenantId, async () => await prisma.venta.updateMany({
      where: { tenantId: a.tenantId, ventaId: { in: [primera.ventaId, segunda.ventaId] } }, data: { estado: 'ANULADA' },
    }));
    expect(await ejecutar(a.tenantId)).toMatchObject({ errores: [], clientesActualizados: 1, cohortesActualizadas: 0 });
    expect(await leer(a)).toMatchObject({ totalCompras: 0, totalGastado: 0, segmentoRfm: null, clv: null, probabilidadChurn: null });
    expect(await cohortes(a.tenantId)).toEqual([]);
    expect(await withTestTenant(a.tenantId, () => leerDistribucionRFM(a.tenantId))).toEqual([]);
    expect(await leer(b)).toEqual(fotoB);
    expect(await cohortes(b.tenantId)).toEqual(cohorteB);
  });
});
