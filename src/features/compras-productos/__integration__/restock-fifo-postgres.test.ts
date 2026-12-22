import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { prisma } from '@/lib/prisma';
import { allocateFifoForVentaItem, getCostoFifoVentaValorado, restaurarAllocacionesFifo } from '@/lib/services/fifo-allocation';
import { assertDisposableDatabase, assertDisposableDatabaseIdentity } from '../../../../scripts/ci/disposable-database.mjs';

assertDisposableDatabase(process.env);

describe('Fuente FIFO de reposiciones — PostgreSQL', () => {
  let tenantId: string, categoriaId: string, almacenId: string, proveedorId: string, puntoDeVentaId: string;
  const nombre = 'restock-fifo-' + randomUUID();
  const fecha = (dia: number) => new Date(Date.UTC(2026, 0, dia));
  beforeAll(async () => {
    const [identity] = await prisma.$queryRaw<Array<{ databaseName: string; roleName: string; serverPort: number }>>`
      SELECT current_database() AS "databaseName", current_user AS "roleName", inet_server_port() AS "serverPort"`;
    assertDisposableDatabaseIdentity(identity, process.env);
    ({ tenantId } = await prisma.tenant.create({ data: { nombre, slug: nombre } }));
    ({ catId: categoriaId } = await prisma.categoria.create({ data: { tenantId, nombre } }));
    ({ almacenId } = await prisma.almacen.create({ data: { tenantId, nombre } }));
    ({ vendorId: proveedorId } = await prisma.vendor.create({ data: { tenantId, nombre } }));
    ({ pvId: puntoDeVentaId } = await prisma.puntoDeVenta.create({ data: { tenantId, nombre } }));
    await prisma.moneda.upsert({ where: { codigo: 'CUP' }, create: { codigo: 'CUP', nombre: 'Peso', simbolo: '$' }, update: {} });
    await prisma.tenantAccountingPolicy.create({ data: { tenantId, functionalCurrencyCode: 'CUP', updatedBy: nombre } });
  });
  afterAll(() => prisma.$disconnect()); // BD desechable; sin mutar datos históricos.

  const producto = () => prisma.producto.create({ data: {
    tenantId, categoriaId, almacenId, vendorId: proveedorId, nombre, stock: 10, precioCosto: 999, precioVenta: 200,
  } });
  const venta = (productoId: string, cantidad: number) => prisma.venta.create({ data: {
    tenantId, puntoDeVentaId, cantidad, total: cantidad * 200,
    items: { create: { productoId, cantidad, precioUnitario: 200, total: cantidad * 200 } },
  }, include: { items: true } });
  async function fuente(productoId: string, cantidad: number, costo: number, dia: number, estado = 'PAGADA') {
    const compra = await prisma.compraProducto.create({ data: { tenantId, productoId, proveedorId,
      numeroFactura: '', facturaUrl: '', cantidad, precioUnitario: costo, total: costo * cantidad,
      formaPago: 'PAGO_COMPLETO', estado, tipoOperacion: 'RESTOCK', fechaCompra: fecha(dia),
    } });
    const lote = await prisma.lote.create({ data: { tenantId, productoId, restockId: compra.compraProductoId,
      codigo: 'RESTOCK-' + compra.compraProductoId, cantidadInicial: cantidad, cantidadDisponible: cantidad,
      monedaRestock: 'CUP', costoRestock: costo, createdAt: fecha(dia),
    } });
    return { compra, lote };
  }

  const asignar = (productoId: string, ventaItemId: string, cantidad: number) =>
    prisma.$transaction(tx => allocateFifoForVentaItem(tx, { tenantId, productoId, ventaItemId, cantidad }));
  it('consume RESTOCK anterior a factura directa y conserva costo histórico frente al precio actual', async () => {
    const { id } = await producto();
    const viejo = await fuente(id, 2, 70, 1);
    const factura = await prisma.compraDocumento.create({ data: { tenantId, proveedorId,
      formaPago: 'PARCIAL', estado: 'RECIBIDA', moneda: 'CUP', fechaCompra: fecha(2),
      items: { create: { tenantId, productoId: id, cantidad: 1, precioUnitario: 100, totalLinea: 100, createdAt: fecha(2) } },
    }, include: { items: true } });
    const nuevo = await fuente(id, 3, 130, 3);
    const v = await venta(id, 4);
    await asignar(id, v.items[0].id, 4);
    const allocations = await prisma.purchaseAllocation.findMany({ where: { ventaItemId: v.items[0].id } });
    expect(allocations).toHaveLength(3);
    expect(allocations).toEqual(expect.arrayContaining([
      expect.objectContaining({ restockId: viejo.compra.compraProductoId, loteId: viejo.lote.id, cantidad: 2 }),
      expect.objectContaining({ compraDocumentoItemId: factura.items[0].compraDocumentoItemId, cantidad: 1 }),
      expect.objectContaining({ restockId: nuevo.compra.compraProductoId, loteId: nuevo.lote.id, cantidad: 1 }),
    ]));
    await prisma.producto.update({ where: { id }, data: { precioCosto: 1500 } });
    expect(await getCostoFifoVentaValorado(prisma, tenantId, v.ventaId)).toMatchObject({
      montoFuncional: 370, cantidad: 4, fuentesSinTasa: [],
    });
    expect((await prisma.lote.findUniqueOrThrow({ where: { id: viejo.lote.id } })).cantidadDisponible).toBe(2);
  });

  it('no asigna dos veces la misma reposición concurrente ni usa compra anulada', async () => {
    const { id } = await producto();
    const activa = await fuente(id, 3, 80, 2);
    await fuente(id, 10, 20, 1, 'ANULADA');
    const a = await venta(id, 2), b = await venta(id, 2);
    await Promise.all([asignar(id, a.items[0].id, 2), asignar(id, b.items[0].id, 2)]);
    const rows = await prisma.purchaseAllocation.findMany({ where: { tenantId, ventaItemId: { in: [a.items[0].id,b.items[0].id] } } });
    expect(rows.map(r => r.cantidad).sort()).toEqual([1,2]);
    expect(rows.every(r => r.restockId === activa.compra.compraProductoId)).toBe(true);
    expect((await prisma.lote.findUniqueOrThrow({ where: { id: activa.lote.id } })).cantidadDisponible).toBe(3);
  });

  it('rechaza valoración con huella válida pero lote de otro producto', async () => {
    const { id } = await producto();
    const otra = await producto();
    await fuente(id, 3, 80, 2);
    const original = await venta(id, 1);
    await asignar(id, original.items[0].id, 1);
    const asignacion = await prisma.purchaseAllocation.findFirstOrThrow({ where: { ventaItemId: original.items[0].id } });
    const falsa = await venta(otra.id, 1);
    const { id: _id, createdAt: _created, updatedAt: _updated, ...evidencia } = asignacion;
    await prisma.purchaseAllocation.create({ data: { ...evidencia, ventaItemId: falsa.items[0].id } });
    expect(await getCostoFifoVentaValorado(prisma, tenantId, falsa.ventaId)).toMatchObject({
      montoFuncional: null, cantidad: 1, fuentesSinTasa: ['PROCEDENCIA_FIFO_NO_VERIFICABLE'],
    });
  });


  it('devuelve primero la factura más antigua y restaura la capacidad RESTOCK una sola vez', async () => {
    const { id } = await producto();
    const factura = await prisma.compraDocumento.create({ data: { tenantId, proveedorId,
      formaPago: 'PARCIAL', estado: 'RECIBIDA', moneda: 'CUP', fechaCompra: fecha(1),
      items: { create: { tenantId, productoId: id, cantidad: 1, precioUnitario: 100, totalLinea: 100, createdAt: fecha(1) } },
    }, include: { items: true } });
    const reposicion = await fuente(id, 3, 80, 2);
    const v = await venta(id, 3);
    await asignar(id, v.items[0].id, 3);
    const devolver = () => prisma.$transaction(tx => restaurarAllocacionesFifo(tx, { tenantId, ventaItemId: v.items[0].id, cantidad: 1 }));
    expect(await devolver()).toMatchObject({ restaurado: 1, costoTotal: 100 });
    expect(await prisma.purchaseAllocation.count({ where: { ventaItemId: v.items[0].id, compraDocumentoItemId: factura.items[0].compraDocumentoItemId } })).toBe(0);
    expect(await devolver()).toMatchObject({ restaurado: 1, costoTotal: 80 });
    const restante = await prisma.purchaseAllocation.findFirstOrThrow({ where: { ventaItemId: v.items[0].id } });
    expect(restante).toMatchObject({ restockId: reposicion.compra.compraProductoId, cantidad: 1 });
    expect(Number(restante.fifoCostoFuncional)).toBe(80);
    const nueva = await venta(id, 3);
    await asignar(id, nueva.items[0].id, 3);
    const nuevas = await prisma.purchaseAllocation.findMany({ where: { ventaItemId: nueva.items[0].id, restockId: reposicion.compra.compraProductoId } });
    expect(nuevas.map(a => a.cantidad)).toEqual([2]);
    expect((await prisma.lote.findUniqueOrThrow({ where: { id: reposicion.lote.id } })).cantidadDisponible).toBe(3);
  });

  it('impide restaurar una asignación RESTOCK de otro producto aunque tenga snapshot válido', async () => {
    const { id } = await producto();
    const otro = await producto();
    await fuente(id, 3, 80, 2);
    const original = await venta(id, 1);
    await asignar(id, original.items[0].id, 1);
    const asignacion = await prisma.purchaseAllocation.findFirstOrThrow({ where: { ventaItemId: original.items[0].id } });
    const falsa = await venta(otro.id, 1);
    const { id: _id, createdAt: _created, updatedAt: _updated, ...evidencia } = asignacion;
    const falsificada = await prisma.purchaseAllocation.create({ data: { ...evidencia, ventaItemId: falsa.items[0].id } });
    await expect(prisma.$transaction(tx => restaurarAllocacionesFifo(tx, { tenantId, ventaItemId: falsa.items[0].id, cantidad: 1 })))
      .rejects.toThrow('PROCEDENCIA_FIFO_NO_VERIFICABLE');
    expect(await prisma.purchaseAllocation.findUnique({ where: { id: falsificada.id } })).toMatchObject({ cantidad: 1 });
  });

});
