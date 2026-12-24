import { afterAll, describe, expect, it, vi } from 'vitest';
import { prisma } from '@/lib/prisma';
import { getCurrentUser } from '@/lib/server-actions/get-current-user';
import { getValorizadoAFechaAction } from '../actions-valorizado';

vi.mock('@/lib/server-actions/get-current-user');

describe('R30 actual PostgreSQL historical valuation readers', () => {
  afterAll(async () => prisma.$disconnect());

  it('preserves known CUP history, refuses mixed source and later restored allocations', async () => {
    const stamp = crypto.randomUUID();
    const tenant = await prisma.tenant.create({ data: { nombre: 'R30 report synthetic', slug: `r30-report-${stamp}` } });
    const tenantId = tenant.tenantId;
    const user = await prisma.user.create({ data: { name: 'R30 QA', email: `r30-report-${stamp}@test.local`, password: 'x' } });
    vi.mocked(getCurrentUser).mockResolvedValue({
      userId: user.userId, role: 'admin', tenantId, tenantRole: 'manager', isActive: true,
      name: user.name, email: user.email,
    });
    const date = (day: number) => new Date(Date.UTC(2026, 0, day));
    {
      const categoria = await prisma.categoria.create({ data: { tenantId, nombre: 'QA' } });
      const almacen = await prisma.almacen.create({ data: { tenantId, nombre: 'QA' } });
      const pv = await prisma.puntoDeVenta.create({ data: { tenantId, nombre: 'QA' } });
      const vendor = await prisma.vendor.create({ data: { tenantId, nombre: 'QA' } });
      const producto = await prisma.producto.create({ data: {
        nombre: 'QA layered product', tenantId, categoriaId: categoria.catId, almacenId: almacen.almacenId,
        precioCosto: 150, precioVenta: 500, stock: 1,
      } });
      const makePurchase = async (moneda: string, precio: number) => {
        const compra = await prisma.compraDocumento.create({ data: {
          tenantId, proveedorId: vendor.vendorId, formaPago: 'EFECTIVO', estado: 'RECIBIDA',
          moneda, fechaCompra: date(1), total: precio,
          items: { create: { tenantId, productoId: producto.id, cantidad: 1, precioUnitario: precio, totalLinea: precio } },
        }, include: { items: true } });
        await prisma.stockMoveLine.create({ data: {
          tenantId, productoTenantId: tenantId, productoId: producto.id, tipoOrigen: 'COMPRA',
          origenId: compra.compraDocumentoId, tipoUbicacion: 'punto_venta', ubicacionId: pv.pvId,
          cantidad: 1, costoUnitario: precio, costoTotal: precio, createdAt: date(1),
        } });
        return compra;
      };
      const first = await makePurchase('CUP', 100);
      await makePurchase('CUP', 200);
      const venta = await prisma.venta.create({ data: {
        tenantId, cantidad: 1, puntoDeVentaId: pv.pvId, total: 500, estado: 'ENTREGADA',
        costoVentaFecha: date(2), createdAt: date(2),
        items: { create: { productoId: producto.id, cantidad: 1, precioUnitario: 500, total: 500 } },
      }, include: { items: true } });
      const allocation = await prisma.purchaseAllocation.create({ data: {
        tenantId, compraDocumentoItemId: first.items[0].compraDocumentoItemId,
        ventaItemId: venta.items[0].id, cantidad: 1, createdAt: date(2),
      } });
      await prisma.stockMoveLine.create({ data: {
        tenantId, productoTenantId: tenantId, productoId: producto.id, tipoOrigen: 'VENTA',
        origenId: venta.ventaId, tipoUbicacion: 'punto_venta', ubicacionId: pv.pvId,
        cantidad: -1, costoUnitario: 100, costoTotal: -100, createdAt: date(2),
      } });
      const cut = { fechaCorte: date(3) };
      expect(await getValorizadoAFechaAction(cut)).toMatchObject({ success: true, data: { valorTotalFifo: 200 } });

      // Represent committed ordinary return persistence without external side effects.
      await prisma.$transaction(async (tx) => {
        await tx.purchaseAllocation.delete({ where: { id: allocation.id } });
        const devolucion = await tx.devolucionVenta.create({ data: {
          tenantId, ventaId: venta.ventaId, subtotal: 500, descuento: 0, total: 500,
          createdById: user.userId, createdAt: date(4), items: { create: {
            ventaItemId: venta.items[0].id, productoId: producto.id, cantidad: 1,
            precioUnitario: 500, total: 500, costoUnitarioDevolucion: 100,
            tipoUbicacion: 'punto_venta', ubicacionId: pv.pvId,
          } },
        } });
        await tx.stockMoveLine.create({ data: {
          tenantId, productoTenantId: tenantId, productoId: producto.id, tipoOrigen: 'VENTA',
          origenId: devolucion.devolucionId, tipoUbicacion: 'punto_venta', ubicacionId: pv.pvId,
          cantidad: 1, costoUnitario: 100, costoTotal: 100, createdAt: date(4),
        } });
      });
      expect(await getValorizadoAFechaAction(cut)).toMatchObject({
        success: false, error: { code: 'VALORIZACION_HISTORICA_NO_VERIFICABLE' },
      });
      // A new as-of cut after the return must still refuse a foreign nominal layer.
      await makePurchase('USD', 100);
      expect(await getValorizadoAFechaAction({ fechaCorte: date(5) })).toMatchObject({
        success: false, error: { code: 'VALORIZACION_MONEDA_NO_VERIFICABLE' },
      });
      // The StockMoveLine ledger is intentionally append-only. As with the
      // existing inventory integration fixture, keep this unique tenant in
      // disposable QA; never disable triggers or delete accounting evidence.
    }
  });
});
