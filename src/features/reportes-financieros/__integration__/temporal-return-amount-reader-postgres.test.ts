import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { assertDisposableDatabase, assertDisposableDatabaseIdentity } from '../../../../scripts/ci/disposable-database.mjs';
import { prisma } from '@/lib/prisma';
import { withTestTenant } from '@/lib/db/tenant-context';
import { buildTemporalCivilWindow } from '../lib/temporal-civil-window';
import { readTemporalProductFacts } from '../lib/temporal-product-reader';
import { readReturnDocumentaryAmounts } from '../lib/temporal-return-amount-reader';

assertDisposableDatabase(process.env);
const dt = (at: string) => new Date(at);
afterAll(async () => prisma.$disconnect());

describe('Documentary return amounts in disposable PostgreSQL', () => {
  it('projects only selected civil returns in the same read snapshot, preserving explicit minor amounts', async () => {
    const [identity] = await prisma.$queryRaw<Array<{ databaseName: string; roleName: string; serverPort: number }>>`
      SELECT current_database() AS "databaseName", current_user AS "roleName", inet_server_port() AS "serverPort"
    `;
    assertDisposableDatabaseIdentity(identity, process.env);
    const prefix = 'temporal-return-amount-' + randomUUID();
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
        precioCosto: 100, precioVenta: 12345, stock: 10,
      } });
      const makeSale = (date: string, unitPrice: number) => prisma.venta.create({
        data: {
          tenantId, cantidad: 4, puntoDeVentaId: pv.pvId,
          estado: 'FACTURADA', costoVentaFecha: dt(date), createdAt: dt(date),
          total: 4 * unitPrice, items: { create: {
            productoId: product.id, cantidad: 4, precioUnitario: unitPrice, total: 4 * unitPrice,
          } },
        }, include: { items: true },
      });
      const historical = await makeSale('2026-11-15T08:00:00Z', 12345);
      const zero = await makeSale('2026-12-01T07:00:00Z', 0);
      const makeReturn = (sale: typeof historical, at: string, total: number, estado: 'REGISTRADA' | 'ANULADA' = 'REGISTRADA') =>
        prisma.devolucionVenta.create({ data: {
          tenantId, ventaId: sale.ventaId, subtotal: total, descuento: 0, total, moneda: 'CUP',
          createdById: user.userId, createdAt: dt(at), estado, items: { create: {
            ventaItemId: sale.items[0].id, productoId: product.id, cantidad: 1,
            precioUnitario: total, total, costoUnitarioDevolucion: 100,
            tipoUbicacion: 'punto_venta', ubicacionId: pv.pvId,
          } },
        } });
      const selected = await makeReturn(historical, '2026-12-01T20:00:00Z', 12345);
      const zeroReturn = await makeReturn(zero, '2026-12-01T11:00:00Z', 0);
      await makeReturn(historical, '2026-12-02T05:00:00Z', 12345);
      await makeReturn(historical, '2026-12-01T18:00:00Z', 12345, 'ANULADA');

      const window = buildTemporalCivilWindow({ start: '2026-12-01', endExclusive: '2026-12-02', timeZone: tenant.contabilidadTimezone });
      const result = await prisma.$transaction(async tx => {
        const candidates = await readTemporalProductFacts(tx, tenantId, window.queryRange);
        const facts = candidates.facts.filter(({ at }) => window.containsInstant(at));
        return readReturnDocumentaryAmounts(tx, tenantId, facts);
      }, { isolationLevel: 'RepeatableRead' });
      expect(result.scope).toBe('RETURN_DOCUMENTARY_AMOUNTS_ONLY');
      expect(result.unresolvedSources).toEqual([]);
      expect(result.amounts).toHaveLength(2);
      expect(result.amounts).toEqual(expect.arrayContaining([
        { kind: 'RETURN', id: selected.devolucionId, currency: 'CUP', amountMinor: '12345' },
        { kind: 'RETURN', id: zeroReturn.devolucionId, currency: 'CUP', amountMinor: '0' },
      ]));
    });
  });
});
