import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { AuthenticatedUser } from '@/lib/auth-middleware';
import { prisma } from '@/lib/prisma';
import { allocateFifoForVentaItem, getCostoFifoVentaValorado } from '@/lib/services/fifo-allocation';
import { deleteCompraProductoAction } from '@/features/compras-productos/actions';
import { expectActionFailure } from '@/test/action-response';
import {
  assertDisposableDatabase, assertDisposableDatabaseIdentity,
} from '../../../../scripts/ci/disposable-database.mjs';

const auth = vi.hoisted(() => ({ user: null as AuthenticatedUser | null }));
vi.mock('@/lib/server-actions/get-current-user', () => ({ getCurrentUser: async () => auth.user }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
const url = assertDisposableDatabase(process.env);

describe('Validez y procedencia FIFO — PostgreSQL', () => {
  const nombre = `r09-${randomUUID()}`;
  let tenantId = '';
  let categoriaId: string;
  let almacenId: string;
  let puntoDeVentaId: string;
  let proveedorId: string;
  const fecha = (dia: number) => new Date(Date.UTC(2026, 0, dia));

  beforeAll(async () => {
    const [identity] = await prisma.$queryRaw<Array<{
      databaseName: string; roleName: string; serverPort: number;
    }>>`SELECT current_database() AS "databaseName", current_user AS "roleName",
      inet_server_port() AS "serverPort"`;
    assertDisposableDatabaseIdentity(identity, process.env);
    ({ tenantId } = await prisma.tenant.create({ data: { nombre, slug: nombre } }));
    ({ catId: categoriaId } = await prisma.categoria.create({ data: { tenantId, nombre } }));
    ({ almacenId } = await prisma.almacen.create({ data: { tenantId, nombre } }));
    ({ pvId: puntoDeVentaId } = await prisma.puntoDeVenta.create({ data: { tenantId, nombre } }));
    ({ vendorId: proveedorId } = await prisma.vendor.create({ data: { tenantId, nombre } }));
    auth.user = { userId: nombre, name: nombre, email: `${nombre}@test.local`, tenantId,
      role: 'regularUser', isActive: true, tenantRole: 'manager', planFeatures: {} };
  });

  afterAll(async () => {
    if (tenantId) {
      const where = { tenantId };
      await prisma.venta.deleteMany({ where });
      await prisma.purchaseReceiptInvoiceAllocation.deleteMany({ where });
      await prisma.lote.deleteMany({ where });
      await prisma.compraDocumento.deleteMany({ where });
      await prisma.recepcion.deleteMany({ where });
      await prisma.ordenCompra.deleteMany({ where });
      await prisma.producto.deleteMany({ where });
      await prisma.vendor.deleteMany({ where });
      await prisma.puntoDeVenta.deleteMany({ where });
      await prisma.categoria.deleteMany({ where });
      await prisma.almacen.deleteMany({ where });
      await prisma.tenant.delete({ where });
    }
    await prisma.$disconnect();
  });

  const producto = () => prisma.producto.create({
    data: { tenantId, categoriaId, almacenId, nombre, stock: 3, precioCosto: 100, precioVenta: 200 },
  });
  const venta = (productoId: string, cantidad: number) => prisma.venta.create({
    data: { tenantId, puntoDeVentaId, cantidad, total: cantidad * 200,
      items: { create: { productoId, cantidad, precioUnitario: 200, total: cantidad * 200 } } },
    include: { items: true },
  });
  const compra = (productoId: string, cantidad: number, estado = 'RECIBIDA', ordenCompraId?: string) =>
    prisma.compraDocumento.create({
      data: { tenantId, proveedorId, formaPago: 'PARCIAL', estado, ordenCompraId, fechaCompra: fecha(2),
        items: { create: { tenantId, productoId, cantidad, precioUnitario: 100,
          totalLinea: cantidad * 100, createdAt: fecha(2) } } },
      include: { items: true },
    });
  async function orden(productoId: string) {
    const orden = await prisma.ordenCompra.create({ data: { tenantId, proveedorId } });
    const item = await prisma.ordenCompraItem.create({
      data: { tenantId, ordenId: orden.id, productoId, cantidadPedida: 2, precioUnitario: 100 },
    });
    return { orden, item };
  }
  async function recepcion(productoId: string, ordenId: string, ordenItemId: string, dia: number) {
    const recibo = await prisma.recepcion.create({ data: { tenantId, ordenId, fecha: fecha(dia) } });
    const item = await prisma.recepcionItem.create({
      data: { tenantId, recepcionId: recibo.id, ordenItemId, productoId, cantidad: 1 },
    });
    const lote = await prisma.lote.create({
      data: { tenantId, productoId, recepcionItemId: item.id, codigo: `lote-${dia}`,
        cantidadInicial: 1, cantidadDisponible: 1, createdAt: fecha(dia) },
    });
    return { item, lote };
  }

  it('dos allocators concurrentes no sobreasignan la primera compra regular', async () => {
    const p = await producto(), a = await compra(p.id, 1), b = await compra(p.id, 1);
    const v1 = await venta(p.id, 1), v2 = await venta(p.id, 1);
    const holder = new Client({ connectionString: url }), observer = new Client({ connectionString: url });
    await Promise.all([holder.connect(), observer.connect()]);
    const suffix = randomUUID().replaceAll('-', ''), key = Math.floor(Math.random() * 1000000000);
    const fn = 'fifo_barrier_' + suffix, tr = 'fifo_trigger_' + suffix;
    let pending: Promise<unknown>[] = [];
    try {
      await holder.query(`CREATE FUNCTION ${fn}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
        IF NEW."tenantId" = TG_ARGV[0] THEN PERFORM pg_advisory_xact_lock(${key}); END IF; RETURN NEW; END; $$`);
      // tenantId proviene del fixture CUID y no de entradas externas.
      expect(tenantId).toMatch(/^[a-zA-Z0-9_-]+$/);
      await holder.query(`CREATE TRIGGER ${tr} BEFORE INSERT ON purchase_allocations FOR EACH ROW EXECUTE FUNCTION ${fn}('${tenantId}')`);
      await holder.query('SELECT pg_advisory_lock($1)', [key]);
      pending = [v1, v2].map(v => prisma.$transaction(tx => allocateFifoForVentaItem(tx, {
        tenantId, productoId: p.id, ventaItemId: v.items[0].id, cantidad: 1,
      })));
      await vi.waitFor(async () => {
        const { rows } = await observer.query(`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database()
          AND wait_event_type = 'Lock' AND (query LIKE '%purchase_allocations%' OR query LIKE '%"Producto"%')`);
        expect(rows[0].n).toBe(2);
      }, { timeout: 5000 });
      await holder.query('SELECT pg_advisory_unlock($1)', [key]);
      await Promise.all(pending);
      const asignaciones = await prisma.purchaseAllocation.findMany({ where: { tenantId, ventaItemId: { in: [v1.items[0].id,v2.items[0].id] } } });
      expect(asignaciones).toHaveLength(2);
      expect(asignaciones.map(x => x.compraDocumentoItemId).sort()).toEqual([a.items[0].compraDocumentoItemId,b.items[0].compraDocumentoItemId].sort());
    } finally {
      await holder.query('SELECT pg_advisory_unlock_all()');
      await Promise.allSettled(pending);
      await holder.query(`DROP TRIGGER IF EXISTS ${tr} ON purchase_allocations; DROP FUNCTION IF EXISTS ${fn}()`);
      await Promise.all([holder.end(), observer.end()]);
    }
  });

  it('#29 no valora dos unidades como costo completo de una venta de tres', async () => {
    const { id } = await producto();
    await compra(id, 2);
    const v = await venta(id, 3);
    await prisma.$transaction(async tx => {
      await allocateFifoForVentaItem(tx, { tenantId, productoId: id, ventaItemId: v.items[0].id, cantidad: 3 });
      expect(await tx.purchaseAllocation.findMany({ where: { ventaItemId: v.items[0].id } }))
        .toEqual([expect.objectContaining({ cantidad: 2 })]);
      expect(await getCostoFifoVentaValorado(tx, tenantId, v.ventaId))
        .toMatchObject({ montoFuncional: null, cantidad: 3, fuentesSinTasa: ['COBERTURA_FIFO_INCOMPLETA'] });
    });
  });

  it('#30 la compra intermedia se consume antes que la segunda recepción', async () => {
    const { id } = await producto();
    const oc = await orden(id);
    const primera = await recepcion(id, oc.orden.id, oc.item.id, 1);
    const entradaDirecta = await compra(id, 1);
    await recepcion(id, oc.orden.id, oc.item.id, 3);
    const previa = await venta(id, 1);
    await prisma.purchaseAllocation.create({ data: { tenantId, ventaItemId: previa.items[0].id,
      cantidad: 1, recepcionItemId: primera.item.id, loteId: primera.lote.id } });
    const actual = await venta(id, 1);
    await prisma.$transaction(tx => allocateFifoForVentaItem(tx, {
      tenantId, productoId: id, ventaItemId: actual.items[0].id, cantidad: 1,
    }));
    expect(await prisma.purchaseAllocation.findMany({ where: { ventaItemId: actual.items[0].id } }))
      .toEqual([expect.objectContaining({ compraDocumentoItemId: entradaDirecta.items[0].compraDocumentoItemId })]);
  });

  it.each([false, true])('#31 impide borrar una fuente consumida con factura de OC=%s', async (conOC) => {
    const { id } = await producto();
    const oc = conOC ? await orden(id) : null;
    const factura = await compra(id, 1, 'ANULADA', oc?.orden.id);
    const linea = factura.items[0].compraDocumentoItemId;
    const v = await venta(id, 1);
    let source: { compraDocumentoItemId: string } | {
      recepcionItemId: string; purchaseReceiptInvoiceAllocationId: string; loteId: string;
    } = { compraDocumentoItemId: linea };
    if (oc) {
      const recibo = await recepcion(id, oc.orden.id, oc.item.id, 1);
      const capa = await prisma.purchaseReceiptInvoiceAllocation.create({
        data: { tenantId, compraDocumentoItemId: linea, recepcionItemId: recibo.item.id, cantidad: 1 },
      });
      source = { recepcionItemId: recibo.item.id, purchaseReceiptInvoiceAllocationId: capa.id, loteId: recibo.lote.id };
    }
    await prisma.purchaseAllocation.create({ data: { tenantId, ventaItemId: v.items[0].id, cantidad: 1, ...source } });
    const respuesta = await deleteCompraProductoAction(factura.compraDocumentoId);
    expect(expectActionFailure(respuesta).error?.code).toBe('HAS_FIFO_HISTORY');
    expect(await prisma.compraDocumento.findUniqueOrThrow({ where: { compraDocumentoId: factura.compraDocumentoId } }))
      .toMatchObject({ deletedAt: null });
  });

  it('permite borrar una compra anulada sin consumos FIFO', async () => {
    const { id } = await producto();
    const factura = await compra(id, 1, 'ANULADA');
    expect((await deleteCompraProductoAction(factura.compraDocumentoId)).success).toBe(true);
  });
});
