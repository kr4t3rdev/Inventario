import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { assertDisposableDatabase, assertDisposableDatabaseIdentity } from '../../../../scripts/ci/disposable-database.mjs';
import { prisma } from '@/lib/prisma';
import { withTestTenant } from '@/lib/db/tenant-context';
import { buildTemporalCivilWindow } from '../lib/temporal-civil-window';
import { readTemporalProductFacts } from '../lib/temporal-product-reader';
import { readSaleDocumentaryUnits } from '../lib/temporal-sale-unit-reader';
import { readReturnDocumentaryUnits } from '../lib/temporal-return-unit-reader';
import { readTemporalMetricsReport } from '../lib/temporal-document-service';

assertDisposableDatabase(process.env);
const dt = (value: string) => new Date(value);
afterAll(async () => prisma.$disconnect());

describe('Historical sale and return unit readers on disposable PostgreSQL', () => {
  it('uses persisted coherent snapshots and preserves unknown legacy lines in the selected period', async () => {
    const [identity] = await prisma.$queryRaw<Array<{ databaseName: string; roleName: string; serverPort: number }>>`
      SELECT current_database() AS "databaseName", current_user AS "roleName", inet_server_port() AS "serverPort"
    `;
    assertDisposableDatabaseIdentity(identity, process.env);
    const prefix = 'temporal-unit-' + randomUUID();
    const tenant = await prisma.tenant.create({ data: { nombre: prefix, slug: prefix, contabilidadTimezone: 'America/New_York' } });
    const tenantId = tenant.tenantId;
    const user = await prisma.user.create({ data: { name: prefix, email: prefix + '@test.local', password: 'synthetic-only' } });
    await withTestTenant(tenantId, async () => {
      const category = await prisma.categoria.create({ data: { tenantId, nombre: prefix } });
      const warehouse = await prisma.almacen.create({ data: { tenantId, nombre: prefix } });
      const pv = await prisma.puntoDeVenta.create({ data: { tenantId, nombre: prefix } });
      const base = await prisma.unidad.create({ data: { tenantId, nombre: prefix + ' pieces', simbolo: 'p', dimension: 'COUNT' } });
      const box = await prisma.unidad.create({ data: { tenantId, nombre: prefix + ' box', simbolo: 'box', dimension: 'COUNT' } });
      const product = await prisma.producto.create({ data: {
        tenantId, nombre: prefix, categoriaId: category.catId, almacenId: warehouse.almacenId,
        unidadId: base.unidadId, precioCosto: 50, precioVenta: 100, stock: 50,
      } });
      await prisma.unidadConversion.create({ data: {
        tenantId, productoId: product.id, baseUnidadId: base.unidadId, unidadId: box.unidadId, factorAStock: '6',
      } });

      const makeSale = async (when: string, quantity: number, snapshot: boolean) =>
        prisma.venta.create({ data: {
          tenantId, cantidad: quantity, puntoDeVentaId: pv.pvId, estado: 'FACTURADA',
          total: quantity * 100, costoVentaFecha: dt(when), createdAt: dt(when),
          items: { create: {
            productoId: product.id, cantidad: quantity, precioUnitario: 100, total: quantity * 100,
            ...(snapshot ? {
              unidadOrigenId: box.unidadId, unidadOrigenNombre: box.nombre, unidadOrigenSimbolo: box.simbolo,
              cantidadOrigen: quantity / 6, precioUnitarioOrigen: 600, factorAStockAplicado: '6',
              unidadBaseIdSnapshot: base.unidadId, unidadBaseNombreSnapshot: base.nombre, unidadBaseSimboloSnapshot: base.simbolo,
            } : {}),
          } },
        }, include: { items: true } });
      const historical = await makeSale('2026-11-25T12:00:00Z', 12, true);
      const current = await makeSale('2026-12-01T07:00:00Z', 6, true);
      const legacy = await makeSale('2026-12-01T09:00:00Z', 4, false);

      const makeReturn = (sale: typeof current, quantity: number, when: string) =>
        prisma.devolucionVenta.create({ data: {
          tenantId, ventaId: sale.ventaId, subtotal: quantity * 100, descuento: 0, total: quantity * 100,
          moneda: 'CUP', createdById: user.userId, createdAt: dt(when),
          items: { create: {
            ventaItemId: sale.items[0].id, productoId: product.id, cantidad: quantity,
            precioUnitario: 100, total: quantity * 100, costoUnitarioDevolucion: 50,
            tipoUbicacion: 'punto_venta', ubicacionId: pv.pvId,
          } },
        }, include: { items: true } });
      const returned = await makeReturn(historical, 3, '2026-12-01T20:00:00Z');
      const legacyReturn = await makeReturn(legacy, 1, '2026-12-01T21:00:00Z');

      const window = buildTemporalCivilWindow({ start: '2026-12-01', endExclusive: '2026-12-02', timeZone: tenant.contabilidadTimezone });
      const [sold, refunds] = await prisma.$transaction(async tx => {
        const candidates = await readTemporalProductFacts(tx, tenantId, window.queryRange);
        const facts = candidates.facts.filter(({ at }) => window.containsInstant(at));
        return Promise.all([readSaleDocumentaryUnits(tx, tenantId, facts), readReturnDocumentaryUnits(tx, tenantId, facts)]);
      }, { isolationLevel: 'RepeatableRead' });

      expect(sold.scope).toBe('SALE_DOCUMENTARY_UNITS_ONLY');
      expect(sold.units).toHaveLength(2);
      expect(sold.units).toEqual(expect.arrayContaining([
        { kind: 'SALE', id: current.items[0].id, productId: product.id, unitId: base.unidadId, quantityBase: '6' },
        { kind: 'SALE', id: legacy.items[0].id, productId: product.id, unitId: null, quantityBase: null },
      ]));
      expect(sold.unresolvedSources).toEqual([{
        saleId: legacy.ventaId, lineId: legacy.items[0].id, productId: product.id, reason: 'MISSING_HISTORICAL_SNAPSHOT',
      }]);
      expect(refunds.scope).toBe('RETURN_DOCUMENTARY_UNITS_ONLY');
      expect(refunds.units).toHaveLength(2);
      expect(refunds.units).toEqual(expect.arrayContaining([
        { kind: 'RETURN', id: returned.items[0].id, productId: product.id, unitId: base.unidadId, quantityBase: '3' },
        { kind: 'RETURN', id: legacyReturn.items[0].id, productId: product.id, unitId: null, quantityBase: null },
      ]));
      expect(refunds.unresolvedSources).toEqual([{
        returnId: legacyReturn.devolucionId, lineId: legacyReturn.items[0].id, productId: product.id, reason: 'MISSING_HISTORICAL_SNAPSHOT',
      }]);

      // Certify the composed reader over the same persisted synthetic facts,
      // with one observed zero-sale day and no historical scale inference.
      for (const day of ['01', '02']) {
        await prisma.turnoPuntoVenta.create({ data: {
          tenantId, puntoDeVentaId: pv.pvId, estado: 'CERRADO',
          fechaApertura: dt(`2026-12-${day}T06:00:00Z`), fechaCierre: dt(`2026-12-${day}T10:00:00Z`),
        } });
      }
      const report = await readTemporalMetricsReport(prisma, tenantId, {
        start: '2026-12-01', endExclusive: '2026-12-03',
      });
      expect(report.documents.saleDocuments.total).toBe(2);
      expect(report.documents.returnDocuments.total).toBe(2);
      expect(report.units.coverage).toBe('INCOMPLETE');
      expect(report.units.groups).toEqual([{
        productId: product.id, unitId: base.unidadId, knownSoldUnits: '6', knownReturnedUnits: '3',
        soldUnits: null, returnedUnits: null, netUnits: null,
      }]);
      expect(report.money.amounts.currencies).toEqual([{
        currency: 'CUP', minorScale: 2, sourceScales: [2], knownSalesMinor: '0', knownReturnsMinor: '400',
        salesMinor: null, returnsMinor: '400', netMinor: null,
      }]);
      expect(report.money.functional).toMatchObject({ status: 'NOT_CERTIFIED', amount: null, coverage: 'INCOMPLETE', currencies: [] });
      expect(report.money.ticketsByCurrency[0].ticket).toBeNull();
      expect(report.observedDaySales.points[0]).toMatchObject({
        observedDays: 2, average: { numerator: 2, denominator: 2 },
        days: [{ date: '2026-12-01', saleDocuments: 2 }, { date: '2026-12-02', saleDocuments: 0 }],
      });
      expect(report.observedShifts.coverage).toBe('NOT_CERTIFIED');
    });
  });
});
