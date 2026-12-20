import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { prisma } from '@/lib/prisma';
import {
  assertDisposableDatabase,
  assertDisposableDatabaseIdentity,
} from '../../../../scripts/ci/disposable-database.mjs';
import { facturarOfertaWorkflow } from '../services/facturar-oferta-workflow';

assertDisposableDatabase(process.env);

describe('facturación de oferta y Kardex — PostgreSQL', () => {
  const label = 'offer-kardex-' + randomUUID();
  let tenantId: string;
  let usuarioId: string;
  let clienteId: string;
  let puntoDeVentaId: string;
  let almacenId: string;
  let categoriaId: string;
  let proveedorId: string;

  beforeAll(async () => {
    const [identity] = await prisma.$queryRaw<Array<{
      databaseName: string; roleName: string; serverPort: number;
    }>>`SELECT current_database() AS "databaseName", current_user AS "roleName",
         inet_server_port() AS "serverPort"`;
    assertDisposableDatabaseIdentity(identity, process.env);
    ({ tenantId } = await prisma.tenant.create({ data: { nombre: label, slug: label } }));
    const now = new Date();
    const year = now.getUTCFullYear(), month = now.getUTCMonth();
    await prisma.periodoContable.create({ data: {
      tenantId, tipo: 'MENSUAL', estado: 'ABIERTO',
      fechaInicio: new Date(Date.UTC(year, month, 1)),
      fechaFin: new Date(Date.UTC(year, month + 1, 1) - 1),
    } });
    const actor = await prisma.user.create({
      data: { name: label, email: label + '@test.invalid', password: 'fixture' },
    });
    usuarioId = actor.userId;
    ({ clienteId } = await prisma.cliente.create({ data: { tenantId, nombre: label } }));
    ({ almacenId } = await prisma.almacen.create({ data: { tenantId, nombre: label } }));
    categoriaId = (await prisma.categoria.create({ data: { tenantId, nombre: label } })).catId;
    proveedorId = (await prisma.vendor.create({ data: { tenantId, nombre: label } })).vendorId;
    puntoDeVentaId = (await prisma.puntoDeVenta.create({
      data: { tenantId, nombre: label },
    })).pvId;
  });

  afterAll(() => prisma.$disconnect());

  async function fixture() {
    const { id: productoId } = await prisma.producto.create({ data: {
      tenantId, almacenId, categoriaId, nombre: label, precioCosto: 70, precioVenta: 100, stock: 0,
    } });
    const { id: stockId } = await prisma.stockUbicacion.create({ data: {
      tenantId, productoId, tipoUbicacion: 'punto_venta', ubicacionId: puntoDeVentaId,
      cantidad: 10, cantidadDisponible: 10,
    } });
    await prisma.compraDocumento.create({ data: {
      tenantId, proveedorId, formaPago: 'EFECTIVO', estado: 'RECIBIDA',
      items: { create: { tenantId, productoId, cantidad: 10, precioUnitario: 60, totalLinea: 600 } },
    } });
    const items = [2, 1].map(cantidad => ({
      productoId, cantidad, precioUnitario: 100, total: cantidad * 100,
    }));
    const oferta = await prisma.oferta.create({ data: {
      tenantId, clienteId, numeroOferta: randomUUID(), subtotal: 300, total: 300,
      items: { create: items },
    } });
    const params = {
      tenantId, clienteId, puntoDeVentaId, usuarioId, ofertaId: oferta.id, items,
      subtotal: 300, total: 300, impuestos: 0, tipoVencimiento: 'plazo',
    };
    return { productoId, stockId, params };
  }

  it('registra una salida por línea aunque el mismo producto se repita, sin doble descuento', async () => {
    const { productoId, stockId, params } = await fixture();
    const facturar = () => prisma.$transaction(tx => facturarOfertaWorkflow(tx, params));
    const result = await facturar();
    await expect(facturar()).rejects.toThrow('venta activa vinculada');
    expect(await prisma.stockUbicacion.findUniqueOrThrow({ where: { id: stockId } }))
      .toMatchObject({ cantidad: 7, cantidadDisponible: 7 });
    expect(await prisma.factura.count({ where: { tenantId, ventaId: result.ventaId } })).toBe(1);
    const fifo = await prisma.purchaseAllocation.aggregate({
      where: { tenantId, ventaItem: { ventaId: result.ventaId } }, _sum: { cantidad: true },
    });
    expect(fifo._sum.cantidad).toBe(3);
    const moves = await prisma.stockMoveLine.findMany({
      where: { tenantId, tipoOrigen: 'VENTA', origenId: result.ventaId },
      orderBy: { secuencia: 'asc' },
    });
    expect(moves).toMatchObject([
      { productoId, tipoUbicacion: 'punto_venta', ubicacionId: puntoDeVentaId,
        secuencia: 'ITEM-0', cantidad: -2, costoUnitario: 70, creadoPorId: usuarioId },
      { productoId, tipoUbicacion: 'punto_venta', ubicacionId: puntoDeVentaId,
        secuencia: 'ITEM-1', cantidad: -1, costoUnitario: 70, creadoPorId: usuarioId },
    ]);
  });

  it('revierte salida, Kardex y documentos si falla la facturación tras asignar FIFO', async () => {
    const { productoId, stockId, params } = await fixture();
    await expect(prisma.$transaction(tx => facturarOfertaWorkflow(tx, {
      ...params, tipoVencimiento: 'fecha',
    }))).rejects.toThrow('La fecha de vencimiento es obligatoria');
    expect(await prisma.stockUbicacion.findUniqueOrThrow({ where: { id: stockId } }))
      .toMatchObject({ cantidad: 10, cantidadDisponible: 10 });
    expect(await prisma.stockMoveLine.count({ where: { tenantId, productoId } })).toBe(0);
    expect(await prisma.venta.count({ where: { tenantId, ofertaId: params.ofertaId } })).toBe(0);
    expect(await prisma.factura.count({
      where: { tenantId, venta: { ofertaId: params.ofertaId } },
    })).toBe(0);
    expect(await prisma.purchaseAllocation.count({
      where: { tenantId, ventaItem: { productoId } },
    })).toBe(0);
  });
});
