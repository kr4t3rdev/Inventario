import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { AuthenticatedUser } from '@/lib/auth-middleware';
import { prisma } from '@/lib/prisma';
import { withTestTenant } from '@/lib/db/tenant-context';
import { createCompraProductoAction } from '@/features/compras-productos/actions';
import { crearOrdenCompra } from '@/features/compras-productos/crear-orden-compra';
import {
  cancelarOrdenCompraAction, confirmarOrdenCompraAction, getOrdenesCompraAction,
  registrarRecepcionAction,
} from '@/features/compras-productos/actions-oc';
import { expectActionFailure, expectActionSuccess } from '@/test/action-response';
import {
  assertDisposableDatabase, assertDisposableDatabaseIdentity,
} from '../../../../scripts/ci/disposable-database.mjs';

const auth = vi.hoisted(() => ({ user: null as AuthenticatedUser | null }));
vi.mock('@/lib/server-actions/get-current-user', () => ({ getCurrentUser: async () => auth.user }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
assertDisposableDatabase(process.env);

describe('Facturación de recepciones y costo — PostgreSQL', () => {
  const nombre = `r07-${randomUUID()}`;
  let tenantId = '';
  let userId: string;
  let proveedorId: string;
  let categoriaId: string;
  let almacenId: string;

  beforeAll(async () => {
    const [identity] = await prisma.$queryRaw<Array<{
      databaseName: string; roleName: string; serverPort: number;
    }>>`SELECT current_database() AS "databaseName", current_user AS "roleName",
      inet_server_port() AS "serverPort"`;
    assertDisposableDatabaseIdentity(identity, process.env);
    ({ tenantId } = await prisma.tenant.create({ data: { nombre, slug: nombre } }));
    ({ userId } = await prisma.user.create({ data: { name: nombre, email: `${nombre}@test.local`, password: 'fixture' } }));
    ({ catId: categoriaId } = await prisma.categoria.create({ data: { tenantId, nombre } }));
    ({ almacenId } = await prisma.almacen.create({ data: { tenantId, nombre } }));
    ({ vendorId: proveedorId } = await prisma.vendor.create({ data: { tenantId, nombre } }));
    auth.user = { userId, tenantId, name: nombre, email: `${nombre}@test.local`, role: 'regularUser',
      tenantRole: 'manager', isActive: true,
      planFeatures: { 'ordenes-compra': true, recepciones: true, 'cuentas-pagar': true } };
  });

  afterAll(async () => {
    if (tenantId) {
      const where = { tenantId };
      await prisma.purchaseReceiptInvoiceAllocation.deleteMany({ where });
      await prisma.proveedorProducto.deleteMany({ where });
      await prisma.compraDocumento.deleteMany({ where });
      await prisma.cuentaPorPagar.deleteMany({ where });
      await prisma.gastoCompra.deleteMany({ where });
      // Guarded disposable database, synthetic tenant only. DDL and cleanup roll back together.
      await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`ALTER TABLE "StockMoveLine" DISABLE TRIGGER "stock_move_line_no_delete"`;
        await tx.stockMoveLine.deleteMany({ where });
        await tx.$executeRaw`ALTER TABLE "StockMoveLine" ENABLE TRIGGER "stock_move_line_no_delete"`;
      });
      await prisma.recepcion.deleteMany({ where });
      await prisma.ordenCompra.deleteMany({ where });
      await prisma.productoCostHistory.deleteMany({ where: { producto: { tenantId } } });
      await prisma.producto.deleteMany({ where });
      await prisma.vendor.deleteMany({ where });
      await prisma.categoria.deleteMany({ where });
      await prisma.ubicacion.deleteMany({ where });
      await prisma.almacen.deleteMany({ where });
      await prisma.tenant.delete({ where });
    }
    if (userId) await prisma.user.deleteMany({ where: { userId } });
    await prisma.$disconnect();
  });

  it('recupera una sola orden móvil tras envíos concurrentes sin alterar existencias', async () => {
    const product = await prisma.producto.create({
      data: { tenantId, categoriaId, almacenId, nombre, stock: 0, precioVenta: 500, precioCosto: 100 },
    });
    const key = randomUUID();
    const input = { proveedorId, items: [{ productoId: product.id, cantidadPedida: 3, precioUnitario: 100 }] };
    const send = (body = input) => withTestTenant(tenantId, () => crearOrdenCompra(body, auth.user!, key));
    const [order, replay] = await Promise.all([send(), send()]);
    expect(order).toMatchObject({ estado: 'BORRADOR', total: 300 });
    expect(replay?.id).toBe(order?.id);
    await expect(send({ ...input, items: [{ ...input.items[0], cantidadPedida: 4 }] }))
      .rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
    expect(await prisma.ordenCompraItem.count({ where: { tenantId, productoId: product.id } })).toBe(1);
    expect(await prisma.stockMoveLine.count({ where: { tenantId, productoId: product.id } })).toBe(0);
    expect(await prisma.stockUbicacion.count({ where: { tenantId, productoId: product.id } })).toBe(0);

    const persisted = await prisma.ordenCompraItem.findFirstOrThrow({
      where: { tenantId, productoId: product.id },
    });
    expectActionSuccess(await confirmarOrdenCompraAction(persisted.ordenId));
    expect(await prisma.stockMoveLine.count({ where: { tenantId, productoId: product.id } })).toBe(0);

    const receipt = {
      ordenId: persisted.ordenId, claveIdempotencia: randomUUID(),
      items: [{ ordenItemId: persisted.id, cantidad: 2 }],
    };
    expectActionSuccess(await registrarRecepcionAction(receipt));
    expectActionSuccess(await registrarRecepcionAction(receipt));
    const movements = await prisma.stockMoveLine.findMany({ where: { tenantId, productoId: product.id } });
    expect(movements.map(movement => movement.cantidad)).toEqual([2]);
    expect((await prisma.stockUbicacion.findFirstOrThrow({
      where: { tenantId, productoId: product.id },
    })).cantidadDisponible).toBe(2);
    expect((await prisma.ordenCompra.findUniqueOrThrow({ where: { id: persisted.ordenId } })).estado)
      .toBe('PARCIAL');
  });

  async function orden(costos: number[], pedido = 4) {
    const stock = costos.length * 4;
    const producto = await prisma.producto.create({
      data: { tenantId, categoriaId, almacenId, nombre, stock, precioVenta: 500,
        precioCosto: costos.reduce((a, b) => a + b, 0) / costos.length },
    });
    const saldo = await prisma.stockUbicacion.create({
      data: { tenantId, productoId: producto.id, tipoUbicacion: 'almacen', ubicacionId: almacenId,
        cantidad: stock, cantidadDisponible: stock },
    });
    const oc = await prisma.ordenCompra.create({
      data: { tenantId, proveedorId, estado: pedido > 4 ? 'PARCIAL' : 'RECIBIDA' },
    });
    const recibos = await Promise.all(costos.map(async (precioUnitario, i) => {
      const linea = await prisma.ordenCompraItem.create({
        data: { tenantId, ordenId: oc.id, productoId: producto.id, cantidadPedida: pedido,
          cantidadRecibida: 4, precioUnitario },
      });
      const recepcion = await prisma.recepcion.create({
        data: { tenantId, ordenId: oc.id, fecha: new Date(Date.UTC(2026, 0, i + 1)) },
      });
      return prisma.recepcionItem.create({
        data: { tenantId, recepcionId: recepcion.id, ordenItemId: linea.id, productoId: producto.id, cantidad: 4 },
      });
    }));
    return { oc, producto, saldo, recibos };
  }

  const facturar = (ordenCompraId: string, productoId: string, precioCosto: number, cantidad = 4) =>
    createCompraProductoAction({
      proveedorId, ordenCompraId, formaPago: 'PAGO_PARCIAL', estado: 'PENDIENTE',
      moneda: 'CUP', numeroFactura: '', facturaUrl: '', items: [{ productoId, precioCosto, cantidad }],
    });

  it('#13–14 devuelve una única recepción con reintentos concurrentes y rechaza otra intención', async () => {
    const { oc, saldo, recibos } = await orden([100], 10);
    const otra = await orden([100], 10);
    const input = {
      ordenId: oc.id, claveIdempotencia: randomUUID(),
      items: [{ ordenItemId: recibos[0].ordenItemId, cantidad: 6 }],
    };
    const resultados = await Promise.all([
      registrarRecepcionAction(input), registrarRecepcionAction(input),
    ]);
    expect(resultados.every((result) => result.success), JSON.stringify(resultados)).toBe(true);
    const datos = resultados.map((result) => expectActionSuccess(result).data);
    const id = datos[0].recepcion.id;
    expect(datos.map((dato) => dato.recepcion.id)).toEqual([id, id]);
    expect(datos.filter((dato) => dato.yaRegistrada)).toHaveLength(1);
    for (const replay of [
      { ...input, ordenId: otra.oc.id, items: [{ ordenItemId: otra.recibos[0].ordenItemId, cantidad: 6 }] },
      { ...input, items: [{ ...input.items[0], cantidad: 4 }] },
      { ...input, items: [{ ...input.items[0], codigoLote: 'OTRO' }] },
    ]) {
      expect(expectActionFailure(await registrarRecepcionAction(replay)).error?.code).toBe('IDEMPOTENCY_CONFLICT');
    }
    expect(await prisma.recepcion.count({ where: { tenantId, claveIdempotencia: input.claveIdempotencia } })).toBe(1);
    expect(await prisma.recepcionItem.count({ where: { tenantId, recepcionId: id } })).toBe(1);
    expect(await prisma.stockMoveLine.count({ where: { tenantId, tipoOrigen: 'COMPRA', origenId: id } })).toBe(1);
    expect(await prisma.stockUbicacion.findUniqueOrThrow({ where: { id: saldo.id } })).toMatchObject({ cantidad: 10 });
    expect(await prisma.ordenCompra.findUniqueOrThrow({ where: { id: oc.id } })).toMatchObject({ estado: 'RECIBIDA' });
    expect(await prisma.stockUbicacion.findUniqueOrThrow({ where: { id: otra.saldo.id } })).toMatchObject({ cantidad: 4 });

    await prisma.recepcion.update({ where: { id }, data: { huellaSolicitud: null } });
    expect(expectActionFailure(await registrarRecepcionAction(input)).error?.code).toBe('IDEMPOTENCY_CONFLICT');
  });

  it('#15 conserva el cierre de una OC con recepciones concurrentes de productos distintos', async () => {
    const { oc, saldo, recibos } = await orden([100], 10);
    const segunda = await orden([200], 10);
    const linea = await prisma.ordenCompraItem.create({
      data: { tenantId, ordenId: oc.id, productoId: segunda.producto.id, cantidadPedida: 3, precioUnitario: 200 },
    });
    const entradas = [[recibos[0].ordenItemId, 6], [linea.id, 3]] as const;
    const resultados = await Promise.all(entradas.map(
      ([ordenItemId, cantidad]) => registrarRecepcionAction({
        ordenId: oc.id, claveIdempotencia: randomUUID(),
        items: [{ ordenItemId, cantidad }],
      }),
    ));
    expect(resultados.map((result) => expectActionSuccess(result).data.estado).sort()).toEqual(['PARCIAL', 'RECIBIDA']);
    expect(await prisma.ordenCompra.findUniqueOrThrow({ where: { id: oc.id } })).toMatchObject({ estado: 'RECIBIDA' });
    expect(await prisma.stockUbicacion.findUniqueOrThrow({ where: { id: saldo.id } })).toMatchObject({ cantidad: 10 });
    expect(await prisma.stockUbicacion.findUniqueOrThrow({ where: { id: segunda.saldo.id } })).toMatchObject({ cantidad: 7 });
  });

  it('#24 cancela el saldo pendiente, pero permite facturar las cuatro unidades ya recibidas', async () => {
    const { oc, producto, saldo, recibos } = await orden([100], 10);
    expect((await cancelarOrdenCompraAction(oc.id)).success).toBe(true);
    expect(expectActionFailure(await registrarRecepcionAction({
      ordenId: oc.id, claveIdempotencia: randomUUID(), items: [{ ordenItemId: recibos[0].ordenItemId, cantidad: 1 }],
    })).error?.code).toBe('ESTADO_INVALIDO');
    const factura = await facturar(oc.id, producto.id, 100);
    expect(factura, JSON.stringify(factura)).toMatchObject({ success: true });
    expect(expectActionFailure(await facturar(oc.id, producto.id, 100, 1)).error?.code)
      .toBe('FACTURA_EXCEDE_RECEPCION');
    expect(await prisma.ordenCompra.findUniqueOrThrow({ where: { id: oc.id } })).toMatchObject({ estado: 'CANCELADA' });
    expect(await prisma.stockUbicacion.findUniqueOrThrow({ where: { id: saldo.id } })).toMatchObject({ cantidad: 4 });
    const vacia = await prisma.ordenCompra.create({ data: { tenantId, proveedorId, estado: 'CANCELADA' } });
    expect(expectActionFailure(await facturar(vacia.id, producto.id, 100, 1)).error?.code)
      .toBe('ORDEN_SIN_RECEPCION');
  });

  it('#25 cuenta solo facturas activas, no anuladas ni borradas', async () => {
    const { oc, producto } = await orden([100, 200]);
    for (const [estado, deletedAt, cantidad] of [
      ['ANULADA', null, 4], ['PENDIENTE', new Date(), 1], ['PENDIENTE', null, 2],
    ] as const) {
      await prisma.compraDocumento.create({
        data: { tenantId, proveedorId, ordenCompraId: oc.id, formaPago: 'PAGO_PARCIAL', estado, deletedAt,
          items: { create: { tenantId, productoId: producto.id, cantidad, precioUnitario: 100, totalLinea: cantidad * 100 } } },
      });
    }
    const res = expectActionSuccess(await getOrdenesCompraAction({ page: 1, limit: 50 }));
    expect(res.data.items.find(x => x.id === oc.id)?.facturadoPorProducto).toEqual({ [producto.id]: 2 });
  });

  it.each([[100, 150], [140, 170]])('#26 ajusta solo contra lo asignado en FIFO: factura a %s, costo %s', async (precio, esperado) => {
    const { oc, producto, saldo, recibos } = await orden([100, 200]);
    const result = await facturar(oc.id, producto.id, precio);
    expect(result, JSON.stringify(result)).toMatchObject({ success: true });
    expect(await prisma.purchaseReceiptInvoiceAllocation.findMany({
      where: { tenantId, recepcionItemId: { in: recibos.map(x => x.id) } },
    })).toEqual([expect.objectContaining({ recepcionItemId: recibos[0].id, cantidad: 4 })]);
    expect(await prisma.producto.findUniqueOrThrow({ where: { id: producto.id } }))
      .toMatchObject({ precioCosto: esperado, stock: 8 });
    expect(await prisma.stockUbicacion.findUniqueOrThrow({ where: { id: saldo.id } })).toMatchObject({ cantidad: 8 });
  });
});
