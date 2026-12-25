import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { assertDisposableDatabase, assertDisposableDatabaseIdentity } from '../../../../scripts/ci/disposable-database.mjs';
import { prisma } from '@/lib/prisma';
import { withTestTenant } from '@/lib/db/tenant-context';
import { readTemporalDocumentReport } from '../lib/temporal-document-service';

assertDisposableDatabase(process.env);

const dt = (at: string) => new Date(at);
afterAll(async () => prisma.$disconnect());

describe('Temporal document service on disposable PostgreSQL', () => {
  it('composes scoped documentary and shift evidence using tenant accounting civil date', async () => {
    const [identity] = await prisma.$queryRaw<Array<{ databaseName: string; roleName: string; serverPort: number }>>`
      SELECT current_database() AS "databaseName", current_user AS "roleName", inet_server_port() AS "serverPort"
    `;
    assertDisposableDatabaseIdentity(identity, process.env);
    const prefix = 'temporal-service-' + randomUUID();
    const tenant = await prisma.tenant.create({ data: {
      nombre: prefix, slug: prefix, contabilidadTimezone: 'America/New_York',
    } });
    const tenantId = tenant.tenantId;
    const user = await prisma.user.create({ data: {
      name: prefix, email: prefix + '@test.local', password: 'synthetic-only',
    } });
    await withTestTenant(tenantId, async () => {
      const category = await prisma.categoria.create({ data: { tenantId, nombre: prefix } });
      const warehouse = await prisma.almacen.create({ data: { tenantId, nombre: prefix } });
      const pv = await prisma.puntoDeVenta.create({ data: { tenantId, nombre: prefix } });
      const product = await prisma.producto.create({ data: {
        tenantId, nombre: prefix, categoriaId: category.catId, almacenId: warehouse.almacenId,
        precioCosto: 100, precioVenta: 200, stock: 1,
      } });
      const makeSale = async (at: Date | null) => prisma.venta.create({
        data: {
          tenantId, cantidad: 1, puntoDeVentaId: pv.pvId, estado: 'FACTURADA',
          costoVentaFecha: at, createdAt: dt('2026-11-25T00:00:00Z'),
          total: 200, items: { create: { productoId: product.id, cantidad: 1, precioUnitario: 200, total: 200 } },
        }, include: { items: true },
      });
      const historical = await makeSale(dt('2026-11-25T07:00:00Z'));
      await makeSale(dt('2026-12-01T04:59:59.999Z'));
      await makeSale(dt('2026-12-01T05:00:00Z'));
      await makeSale(dt('2026-12-02T04:59:59.999Z'));
      await makeSale(dt('2026-12-02T05:00:00Z'));
      await makeSale(null);

      await prisma.devolucionVenta.create({ data: {
        tenantId, ventaId: historical.ventaId, subtotal: 200, descuento: 0, total: 200,
        createdById: user.userId, createdAt: dt('2026-12-01T20:00:00Z'),
        items: { create: {
          ventaItemId: historical.items[0].id, productoId: product.id, cantidad: 1,
          precioUnitario: 200, total: 200, costoUnitarioDevolucion: 100,
          tipoUbicacion: 'punto_venta', ubicacionId: pv.pvId,
        } },
      } });
      await prisma.turnoPuntoVenta.create({ data: {
        tenantId, puntoDeVentaId: pv.pvId, estado: 'CERRADO',
        fechaApertura: dt('2026-12-01T04:30:00Z'), fechaCierre: dt('2026-12-01T06:00:00Z'),
      } });
      const incomplete = await prisma.turnoPuntoVenta.create({ data: {
        tenantId, puntoDeVentaId: pv.pvId, estado: 'ABIERTO',
        fechaApertura: dt('2026-12-01T08:00:00Z'), fechaCierre: null,
      } });

      const result = await readTemporalDocumentReport(prisma, tenantId, {
        start: '2026-12-01', endExclusive: '2026-12-02',
      });
      expect(result.range.timeZone).toBe('America/New_York');
      expect(result.documents.saleDocuments.total).toBe(2);
      expect(result.documents.saleDocuments.hours[0].count).toBe(1);
      expect(result.documents.saleDocuments.hours[23].count).toBe(1);
      expect(result.documents.returnDocuments.total).toBe(1);
      expect(result.documents.returnDocuments.hours[15].count).toBe(1);
      expect(result.documents.diagnostics.undatedSaleDocumentsTenantWide).toBe(1);
      expect(result.observedShifts.status).toBe('OBSERVED_INTERVALS');
      expect(result.observedShifts.coverage).toBe('NOT_CERTIFIED');
      expect(result.observedShifts.points).toHaveLength(1);
      expect(result.observedShifts.points[0].milliseconds).toBe(3_600_000);
      expect(result.observedShifts.points[0].hours[0]).toBe(3_600_000);
      expect(result.observedShifts.unresolvedCandidateShifts).toMatchObject({
        scope: 'QUERY_ENVELOPE_NOT_CIVIL_PERIOD', shifts: [{ id: incomplete.id, reason: 'NOT_CLOSED' }],
      });
    });
  });
});
