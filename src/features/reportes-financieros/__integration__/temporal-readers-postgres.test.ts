import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { assertDisposableDatabase, assertDisposableDatabaseIdentity } from '../../../../scripts/ci/disposable-database.mjs';
import { prisma } from '@/lib/prisma';
import { withTestTenant } from '@/lib/db/tenant-context';
import { readTemporalProductFacts } from '../lib/temporal-product-reader';
import { readObservedShiftIntervals } from '../lib/temporal-shift-reader';

assertDisposableDatabase(process.env);

const date = (day: number, hour = 0) => new Date(Date.UTC(2026, 11, day, hour));
const range = { start: date(3), endExclusive: date(4) };
const prefix = 'temporal-report-' + randomUUID();
let tenantId: string, userId: string, pvId: string, secondPvId: string, productId: string;

beforeAll(async () => {
  const [identity] = await prisma.$queryRaw<Array<{ databaseName: string; roleName: string; serverPort: number }>>`
    SELECT current_database() AS "databaseName", current_user AS "roleName", inet_server_port() AS "serverPort"
  `;
  assertDisposableDatabaseIdentity(identity, process.env);
  tenantId = (await prisma.tenant.create({ data: { nombre: prefix, slug: prefix } })).tenantId;
  userId = (await prisma.user.create({ data: { name: prefix, email: prefix + '@test.local', password: 'synthetic-only' } })).userId;
  await withTestTenant(tenantId, async () => {
    const category = await prisma.categoria.create({ data: { tenantId, nombre: prefix } });
    const warehouse = await prisma.almacen.create({ data: { tenantId, nombre: prefix } });
    pvId = (await prisma.puntoDeVenta.create({ data: { tenantId, nombre: prefix + '-pv1' } })).pvId;
    secondPvId = (await prisma.puntoDeVenta.create({ data: { tenantId, nombre: prefix + '-pv2' } })).pvId;
    const product = await prisma.producto.create({ data: {
      tenantId, nombre: prefix, categoriaId: category.catId, almacenId: warehouse.almacenId,
      precioCosto: 100, precioVenta: 200, stock: 1,
    } });
    productId = product.id;
  });
});
afterAll(async () => prisma.$disconnect());

function inTenant<T>(fn: () => Promise<T>) {
  return withTestTenant(tenantId, fn);
}

describe('Temporal documentary readers against disposable PostgreSQL', () => {
  it('selects documentary events within exclusive range, retaining historical unknowns', async () => {
    await inTenant(async () => {
      const makeSale = async (effective: Date | null, options: {
        estado?: 'ENTREGADA' | 'FACTURADA' | 'ANULADA' | 'PEDIDO';
        legacy?: boolean; noProduct?: boolean; parent?: string; deletedAt?: Date; createdAt?: Date;
      } = {}) => prisma.venta.create({
        data: {
          tenantId, cantidad: 2, puntoDeVentaId: pvId, estado: options.estado ?? 'FACTURADA',
          costoVentaFecha: effective, createdAt: options.createdAt ?? date(1),
          ventaPadreId: options.parent, deletedAt: options.deletedAt,
          total: 400,
          ...(options.legacy ? { productoId: productId } : options.noProduct ? {} : {
            items: { create: [
              { productoId: productId, cantidad: 1, precioUnitario: 200, total: 200 },
              { productoId: productId, cantidad: 1, precioUnitario: 200, total: 200 },
            ] },
          }),
        }, include: { items: true },
      });
      const original = await makeSale(date(1, 12));
      const delivered = await makeSale(date(3, 14), { estado: 'ENTREGADA' });
      const legacy = await makeSale(range.start, { legacy: true });
      await makeSale(range.endExclusive);
      await makeSale(null, { estado: 'PEDIDO' });
      await makeSale(date(3, 10), { estado: 'ANULADA' });
      await makeSale(date(3, 10), { deletedAt: date(3, 11) });
      await makeSale(date(3, 11), { parent: delivered.ventaId });
      await makeSale(date(3, 14), { noProduct: true });
      const undated = await makeSale(null, { legacy: true });

      const makeReturn = async (sale: typeof original, at: Date, estado: 'REGISTRADA' | 'ANULADA' = 'REGISTRADA') =>
        prisma.devolucionVenta.create({ data: {
          tenantId, ventaId: sale.ventaId, subtotal: 200, descuento: 0, total: 200,
          createdById: userId, createdAt: at, estado, items: { create: {
            ventaItemId: sale.items[0].id, productoId: productId, cantidad: 1,
            precioUnitario: 200, total: 200, costoUnitarioDevolucion: 100,
            tipoUbicacion: 'punto_venta', ubicacionId: pvId,
          } },
        } });
      const refund = await makeReturn(original, date(3, 15));
      const refundInRange = await makeReturn(delivered, date(3, 16));
      await makeReturn(original, date(3, 17), 'ANULADA');
      await makeReturn(delivered, range.endExclusive);

      const result = await prisma.$transaction(tx => readTemporalProductFacts(tx, tenantId, range),
        { isolationLevel: 'RepeatableRead' });
      expect(result.facts.map(({ id }) => id).sort()).toEqual([
        delivered.ventaId, legacy.ventaId, refund.devolucionId, refundInRange.devolucionId,
      ].sort());
      expect(result.facts.find(fact => fact.id === refund.devolucionId)).toMatchObject({
        kind: 'RETURN', at: date(3, 15), saleId: original.ventaId,
      });
      expect(result.undatedSaleDocumentsTenantWide).toBe(1);
      expect(result.facts.some(fact => fact.id === undated.ventaId)).toBe(false);
    });
  });

  it('reads documented overlapping shifts, clips and unites them while preserving unknowns', async () => {
    await inTenant(async () => {
      const makeShift = async (open: Date, close: Date | null, pv = pvId, estado: 'CERRADO' | 'ABIERTO' = 'CERRADO') =>
        prisma.turnoPuntoVenta.create({ data: {
          tenantId, puntoDeVentaId: pv, fechaApertura: open, fechaCierre: close, estado,
        } });
      await makeShift(date(2, 22), range.start);
      await makeShift(date(2, 23), date(3, 2));
      await makeShift(date(3, 1), date(3, 4));
      await makeShift(date(3, 22), date(4, 2));
      await makeShift(date(3, 8), date(3, 9), secondPvId);
      const incomplete = await makeShift(date(2, 10), null, secondPvId, 'ABIERTO');
      await makeShift(range.endExclusive, date(4, 2));

      const result = await prisma.$transaction(tx => readObservedShiftIntervals(tx, tenantId, range),
        { isolationLevel: 'RepeatableRead' });
      expect(result.status).toBe('OBSERVED_INTERVALS');
      expect(result.points.find(point => point.pointOfSaleId === pvId)).toMatchObject({
        milliseconds: 6 * 3_600_000,
        intervals: [
          { start: range.start, endExclusive: date(3, 4) },
          { start: date(3, 22), endExclusive: range.endExclusive },
        ],
      });
      expect(result.points.find(point => point.pointOfSaleId === secondPvId)?.milliseconds).toBe(3_600_000);
      expect(result.unresolved).toMatchObject([{ id: incomplete.id, reason: 'NOT_CLOSED' }]);
    });
  });
});
