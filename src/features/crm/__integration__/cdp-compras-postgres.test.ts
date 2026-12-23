import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@/generated/prisma/client';
import { assertDisposableDatabase, assertDisposableDatabaseIdentity } from '../../../../scripts/ci/disposable-database.mjs';
import { registrarCompraEnPerfil } from '../services/cdp-perfil-service';
import { revertirCompraEnPerfil } from '../services/cdp-reversion-service';

assertDisposableDatabase(process.env);
let db: PrismaClient;
let verified = false;
const tenantId = crypto.randomUUID();
const clienteId = crypto.randomUUID();
const pvId = crypto.randomUUID();
const anterior = new Date('2026-11-30T00:00:00Z');
const reciente = new Date('2026-12-01T00:00:00Z');
const scope = { tenantId, clienteId };
const perfil = () => db.cliente.findUniqueOrThrow({ where: { clienteId } });
const crear = (total: number, costoVentaFecha = reciente, cdpCompraProcesada?: boolean | null) => db.venta.create({ data: {
  ...scope, puntoDeVentaId: pvId, cantidad: 1, total, costoVentaFecha, cdpCompraProcesada,
} });
const contar = (ventaId: string) => db.$transaction(tx => registrarCompraEnPerfil(tx, { ...scope, ventaId }));

describe('CDP real sin ledger de puntos', () => {
  beforeAll(async () => {
    const { createPrismaClient } = await import('@/lib/db/create-prisma-client');
    db = createPrismaClient();
    const [identity] = await db.$queryRaw<Array<{ databaseName: string; roleName: string; serverPort: number }>>`
      SELECT current_database() AS "databaseName", current_user AS "roleName", inet_server_port() AS "serverPort"`;
    assertDisposableDatabaseIdentity(identity, process.env);
    verified = true;
    await db.tenant.create({ data: { tenantId, nombre: 'CDP test' } });
    await db.puntoDeVenta.create({ data: { tenantId, pvId, nombre: 'Caja' } });
    await db.cliente.create({ data: { ...scope, nombre: 'Cliente test' } });
  });
  afterAll(async () => {
    try {
      if (verified) {
        await db.devolucionVenta.deleteMany({ where: { tenantId } });
        await db.venta.deleteMany({ where: { tenantId } });
        await db.producto.deleteMany({ where: { tenantId } });
        await db.almacen.deleteMany({ where: { tenantId } });
        await db.categoria.deleteMany({ where: { tenantId } });
        await db.cliente.deleteMany({ where: { tenantId } });
        await db.puntoDeVenta.deleteMany({ where: { tenantId } });
        await db.tenant.deleteMany({ where: { tenantId } });
      }
    } finally { await db?.$disconnect(); }
  });
  it('concurrente: inicializa nulos, cuenta dos ventas distintas y no duplica replay', async () => {
    const a = await crear(199), b = await crear(101, anterior);
    const result = await Promise.all([contar(a.ventaId), contar(a.ventaId), contar(b.ventaId)]);
    expect(result.filter(Boolean)).toHaveLength(2);
    expect(await perfil()).toMatchObject({ totalComprado: 300, cantidadCompras: 2, ultimaCompra: reciente });
    expect(await db.historialPuntos.count({ where: scope })).toBe(0);
  });
  it('no recontabiliza históricos ni ventas de otro tenant, rollback permite retry', async () => {
    const viejo = await crear(100, anterior, null), v = await crear(50, anterior);
    expect(await contar(viejo.ventaId)).toBe(false);
    expect(await db.$transaction(tx => registrarCompraEnPerfil(tx, { ...scope, tenantId: 'ajeno', ventaId: v.ventaId }))).toBe(false);
    await expect(db.$transaction(async tx => {
      await registrarCompraEnPerfil(tx, { ...scope, ventaId: v.ventaId });
      throw new Error('rollback CDP');
    })).rejects.toThrow('rollback CDP');
    expect(await perfil()).toMatchObject({ totalComprado: 300, cantidadCompras: 2, ultimaCompra: reciente });
    expect(await db.venta.findUniqueOrThrow({ where: { ventaId: v.ventaId } })).toMatchObject({ cdpCompraProcesada: false });
    expect(await contar(v.ventaId)).toBe(true);
    expect(await perfil()).toMatchObject({ totalComprado: 350, cantidadCompras: 3, ultimaCompra: reciente });
  });
  it('revierte importes de compra contada sin puntos, serializa parciales y resta frecuencia una vez', async () => {
    const ultima = new Date('2026-12-02T00:00:00Z');
    const v = await crear(300, ultima);
    await contar(v.ventaId);
    const devolver = (total: number, fail = false) => db.$transaction(async tx => {
      await tx.$queryRaw`SELECT "ventaId" FROM "Venta" WHERE "tenantId"=${tenantId} AND "ventaId"=${v.ventaId} FOR UPDATE`;
      const d = await tx.devolucionVenta.create({ data: { tenantId, ventaId: v.ventaId,
        total, subtotal: total, descuento: 0, createdById: 'synthetic' } });
      const input = { tenantId, ventaId: v.ventaId, origen: 'DEVOLUCION' as const, devolucionId: d.devolucionId };
      const ajustada = await revertirCompraEnPerfil(tx, input);
      if (fail) throw new Error('rollback ajuste CDP');
      return { input, ajustada };
    });
    await expect(devolver(100, true)).rejects.toThrow('rollback ajuste CDP');
    expect(await perfil()).toMatchObject({ totalComprado: 650, cantidadCompras: 4, ultimaCompra: ultima });
    expect(await db.devolucionVenta.count({ where: { tenantId, ventaId: v.ventaId } })).toBe(0);
    const parciales = await Promise.all([devolver(100), devolver(100)]);
    expect(parciales.map(p => p.ajustada)).toEqual([true, true]);
    expect(await perfil()).toMatchObject({ totalComprado: 450, cantidadCompras: 4, ultimaCompra: ultima });
    expect(await db.$transaction(tx => revertirCompraEnPerfil(tx, parciales[0].input))).toBe(false);
    expect((await devolver(100)).ajustada).toBe(true);
    expect(await perfil()).toMatchObject({ totalComprado: 350, cantidadCompras: 3, ultimaCompra: reciente });
    expect(await db.venta.findUniqueOrThrow({ where: { ventaId: v.ventaId } })).toMatchObject({
      cdpImporteRevertido: 300, cdpFrecuenciaRevertida: true,
    });
    expect(await db.historialPuntos.count({ where: scope })).toBe(0);
  });
  it('anulación solo resta el saldo pendiente y no fabrica historial legacy', async () => {
    const v = await crear(125), legacy = await crear(90, anterior, null);
    await contar(v.ventaId);
    const anular = (ventaId: string) => db.$transaction(async tx => {
      await tx.venta.update({ where: { tenantId, ventaId }, data: { estado: 'ANULADA', deletedAt: new Date() } });
      return revertirCompraEnPerfil(tx, { tenantId, ventaId, origen: 'ANULACION' });
    });
    expect(await anular(legacy.ventaId)).toBe(false);
    await expect(db.$transaction(tx => revertirCompraEnPerfil(tx, { tenantId: 'ajeno', ventaId: v.ventaId, origen: 'ANULACION' }))).rejects.toMatchObject({ code: 'CDP_CONFLICTO' });
    await db.$transaction(async tx => {
      const d = await tx.devolucionVenta.create({ data: { tenantId, ventaId: v.ventaId,
        subtotal: 25, descuento: 0, total: 25, createdById: 'synthetic' } });
      expect(await revertirCompraEnPerfil(tx, { tenantId, ventaId: v.ventaId, origen: 'DEVOLUCION', devolucionId: d.devolucionId })).toBe(true);
    });
    expect(await perfil()).toMatchObject({ totalComprado: 450, cantidadCompras: 4 });
    expect(await anular(v.ventaId)).toBe(true);
    expect(await anular(v.ventaId)).toBe(false);
    expect(await perfil()).toMatchObject({ totalComprado: 350, cantidadCompras: 3, ultimaCompra: reciente });
  });

  it.each([{ total: 0, precio: 0 }, { total: 120, precio: 50 }])(
    'retira frecuencia por todas las líneas, incluso neto cero o transporte retenido ($total)',
    async ({ total, precio }) => {
      const anterior = await perfil();
      const categoria = await db.categoria.create({ data: { tenantId, nombre: 'Test' } });
      const almacen = await db.almacen.create({ data: { tenantId, nombre: 'Test' } });
      const producto = await db.producto.create({ data: { tenantId, nombre: 'Test', precioCosto: 0,
        precioVenta: precio, stock: 2, categoriaId: categoria.catId, almacenId: almacen.almacenId } });
      const fecha = new Date('2026-12-03T00:00:00Z');
      const v = await db.venta.create({ data: { ...scope, puntoDeVentaId: pvId, cantidad: 2, total,
        costoVentaFecha: fecha, items: { create: { productoId: producto.id, cantidad: 2, precioUnitario: precio, total: precio * 2 } } },
        include: { items: true } });
      await contar(v.ventaId);
      const devolver = () => db.$transaction(async tx => {
        const d = await tx.devolucionVenta.create({ data: { tenantId, ventaId: v.ventaId, subtotal: precio, descuento: 0,
          total: precio, createdById: 'synthetic', items: { create: { ventaItemId: v.items[0].id, productoId: producto.id,
            cantidad: 1, precioUnitario: precio, total: precio, costoUnitarioDevolucion: 0, tipoUbicacion: 'punto_venta', ubicacionId: pvId } } } });
        return revertirCompraEnPerfil(tx, { tenantId, ventaId: v.ventaId, origen: 'DEVOLUCION', devolucionId: d.devolucionId });
      });
      await devolver();
      expect(await perfil()).toMatchObject({ totalComprado: anterior.totalComprado! + total - precio,
        cantidadCompras: anterior.cantidadCompras! + 1, ultimaCompra: fecha });
      expect(await devolver()).toBe(true);
      expect(await perfil()).toMatchObject({ totalComprado: anterior.totalComprado! + total - precio * 2,
        cantidadCompras: anterior.cantidadCompras, ultimaCompra: anterior.ultimaCompra });
      expect(await db.venta.findUniqueOrThrow({ where: { ventaId: v.ventaId } })).toMatchObject({
        cdpImporteRevertido: precio * 2, cdpFrecuenciaRevertida: true,
      });
    },
  );

});
