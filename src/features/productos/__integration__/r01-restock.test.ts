import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { prisma } from '@/lib/prisma';
import type { AuthenticatedUser } from '@/lib/auth-middleware';
import { expectActionSuccess } from '@/test/action-response';
import { assertDisposableDatabase, assertDisposableDatabaseIdentity } from '../../../../scripts/ci/disposable-database.mjs';
import { restockProductoAction, anularRestockAction } from '../actions-restock';
import { createCompraProductoAction, anularCompraProductoAction } from '@/features/compras-productos/actions';
import { createTransferenciaAction, deleteTransferenciaAction, updateTransferenciaAction } from '@/features/transferencias/actions';
import { createMermaAction, deleteMermaAction } from '@/features/mermas/actions';
import { createAjusteAction, anularAjusteAction } from '@/features/inventario/actions-ajustes';
import { getRestockHistoryAction } from '../actions-stock';
import { comprobarElegibilidadRestock } from '../services/restock-reversal-eligibility';
import { anularRestockInterno } from '../services/restock-reversal';
import { revertirMovimientoKardex } from '@/features/inventario/movimientos';
import { applyPagoGastoWorkflow } from '@/lib/services/pago-gastos-workflow';
import { verifyAppliedFxEvidence } from '@/features/contabilidad/domain/fx-evidence';
import { construirEventoLiquidacion } from '@/features/contabilidad-formal/services/settlement-posting-service';
import { allocateFifoForVentaItem, getCostoFifoVentaValorado, restaurarAllocacionesFifo } from '@/lib/services/fifo-allocation';

const { auth } = vi.hoisted(() => ({ auth: { user: null as AuthenticatedUser | null } }));
vi.mock('@/lib/server-actions/get-current-user', () => ({ getCurrentUser: async () => auth.user }));
vi.mock('@/lib/notificaciones-utils', async importOriginal => ({ ...await importOriginal<Record<string, unknown>>(), notificarTransferencia: vi.fn(), notificarMerma: vi.fn() }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
const url = assertDisposableDatabase(process.env);

describe('Reposición R1 con PostgreSQL desechable', () => {
  const nombre = `r01-${randomUUID()}`;
  let tenantId: string, categoriaId: string, almacenId: string, vendorId: string;
  let sku = 0;


  beforeAll(async () => {
    const [identity] = await prisma.$queryRaw<Array<{ databaseName: string; roleName: string; serverPort: number }>>`
      SELECT current_database() AS "databaseName", current_user AS "roleName", inet_server_port() AS "serverPort"`;
    assertDisposableDatabaseIdentity(identity, process.env);
    ({ tenantId } = await prisma.tenant.create({ data: { nombre, slug: nombre } }));
    await prisma.moneda.upsert({ where: { codigo: 'CUP' }, create: { codigo: 'CUP', nombre: 'Peso', simbolo: '$' }, update: {} });
    await prisma.moneda.upsert({ where: { codigo: 'USD' }, create: { codigo: 'USD', nombre: 'Dólar', simbolo: '$' }, update: {} });
    await prisma.tenantAccountingPolicy.create({ data: { tenantId, functionalCurrencyCode: 'CUP', updatedBy: nombre } });
    const now = new Date();
    const year = now.getUTCFullYear(), month = now.getUTCMonth();
    await prisma.periodoContable.create({ data: {
      tenantId, tipo: 'MENSUAL', estado: 'ABIERTO',
      fechaInicio: new Date(Date.UTC(year, month, 1)),
      fechaFin: new Date(Date.UTC(year, month + 1, 1) - 1),
    } });
    const { userId } = await prisma.user.create({ data: { name: nombre, email: `${nombre}@test.local`, password: 'fixture' } });
    ({ catId: categoriaId } = await prisma.categoria.create({ data: { nombre, tenantId } }));
    ({ almacenId } = await prisma.almacen.create({ data: { nombre, tenantId } }));
    ({ vendorId } = await prisma.vendor.create({ data: { nombre, tenantId } }));
    auth.user = {
      userId, tenantId, name: nombre, email: `${nombre}@test.local`, role: 'admin',
      tenantRole: 'manager', isActive: true, planFeatures: { 'cuentas-pagar': true },
    };
  });

  // El runner elimina la BD efímera completa. No se modifican triggers ni se borran filas históricas.
  afterAll(() => prisma.$disconnect());

  async function fixture() {
    const { id } = await prisma.producto.create({ data: {
      tenantId, categoriaId, almacenId, vendorId, nombre, stock: 100,
      precioCosto: 100, precioVenta: 150, codigoInterno: String(10000000000 + ++sku),
    } });
    await prisma.stockUbicacion.create({ data: {
      tenantId, productoId: id, tipoUbicacion: 'almacen', ubicacionId: almacenId,
      cantidad: 100, cantidadDisponible: 100,
    } });
    return id;
  }

  const request = (productoId: string, cantidad: number) => ({
    productoId, cantidad, idempotencyKey: randomUUID(), formaPago: 'PAGO_PARCIAL' as const, estado: 'PENDIENTE' as const,
  });

  it('conserva el SKU en reposición automática con cambio de precios', async () => {
    const id = await fixture();
    const result = expectActionSuccess(await restockProductoAction({
      ...request(id, 20), precioCosto: 120, precioVenta: 180, tipoRestock: 'auto',
    })).data;
    expect(result.producto.id).toBe(id);
    expect(result.producto.stock).toBe(120);
    expect(result.productInstance).toBeNull();
    expect(await prisma.producto.count({ where: { tenantId, productoPadreId: id } })).toBe(0);
  });

  it('conserva SKU real en reposición automática y no agrupa productos con SKU nulo', async () => {
    const id = await fixture();
    const otro = await fixture();
    await prisma.producto.update({ where: { id }, data: { sku: 'SKU-' + randomUUID() } });
    const original = await prisma.producto.findUniqueOrThrow({ where: { id } });
    const result = expectActionSuccess(await restockProductoAction({ ...request(id, 5), tipoRestock: 'auto' })).data;
    expect(result.producto.id).toBe(id);
    expect((await prisma.producto.findUniqueOrThrow({ where: { id } })).sku).toBe(original.sku);
    const nulo = await fixture();
    expectActionSuccess(await restockProductoAction({ ...request(nulo, 7), tipoRestock: 'sumar_stock' }));
    expect(await prisma.producto.findUniqueOrThrow({ where: { id: nulo } })).toMatchObject({ sku: null, stock: 107 });
    expect(await prisma.producto.findUniqueOrThrow({ where: { id: otro } })).toMatchObject({ sku: null, stock: 100 });
  });

  it('nueva_instancia explícita no duplica el código interno ni el SKU del producto padre', async () => {
    const id = await fixture();
    const sku = 'SKU-' + randomUUID();
    await prisma.producto.update({ where: { id }, data: { sku } });
    const original = await prisma.producto.findUniqueOrThrow({ where: { id } });
    const input = { ...request(id, 5), tipoRestock: 'nueva_instancia' as const, precioCosto: 120 };
    const first = expectActionSuccess(await restockProductoAction(input)).data;
    expect(first.producto.id).not.toBe(id);
    expect(first.productInstance?.id).toBe(first.producto.id);
    expect(await prisma.producto.findUniqueOrThrow({ where: { id: first.producto.id } })).toMatchObject({
      productoPadreId: id, codigoInterno: null, sku: null, stock: 5,
    });
    expect(await prisma.producto.findUniqueOrThrow({ where: { id } })).toMatchObject({
      stock: 100, codigoInterno: original.codigoInterno, sku,
    });
    expect(expectActionSuccess(await restockProductoAction(input)).data).toEqual(first);
    expect(await prisma.producto.count({ where: { tenantId, productoPadreId: id } })).toBe(1);
    expect(await prisma.compraProducto.count({ where: { tenantId, productoId: first.producto.id } })).toBe(1);
    expect(await prisma.stockMoveLine.count({ where: { tenantId, productoId: first.producto.id } })).toBe(1);
    expect(await prisma.lote.count({ where: { tenantId, productoId: id } })).toBe(0);
    expect(await prisma.lote.findFirst({ where: { tenantId, productoId: first.producto.id } })).toMatchObject({
      cantidadInicial: 5, cantidadDisponible: 5, monedaRestock: 'CUP',
    });
  });

  it.each([false, true, null])('compra directa y reposición comparten saldo físico y promedio; orden compra primero=%s', async compraPrimero => {
    const id = await fixture();
    const compra = () => createCompraProductoAction({ facturaUrl: '', moneda: 'CUP', proveedorId: vendorId,
      numeroFactura: randomUUID(), formaPago: 'PAGO_PARCIAL', estado: 'PENDIENTE', items: [{ productoId: id, cantidad: 20, precioCosto: 160 }] });
    const restock = () => restockProductoAction({ ...request(id, 30), precioCosto: 230 });
    if (compraPrimero === null) (await Promise.all([compra(), restock()])).forEach(expectActionSuccess);
    else if (compraPrimero) { expectActionSuccess(await compra()); expectActionSuccess(await restock()); }
    else { expectActionSuccess(await restock()); expectActionSuccess(await compra()); }
    expect(await prisma.producto.findUniqueOrThrow({ where: { id } })).toMatchObject({ stock: 150, precioCosto: 134 });
    expect(await prisma.stockUbicacion.findFirst({ where: { tenantId, productoId: id } })).toMatchObject({ cantidad: 150, cantidadDisponible: 150 });
  });

  it('una clave RESTOCK no cruza tenants ni evita una autorización revocada', async () => {
    const original = auth.user!;
    const id = await fixture(), input = request(id, 5);
    const first = expectActionSuccess(await restockProductoAction(input)).data;
    const suffix = randomUUID(), otro = await prisma.tenant.create({ data: { nombre: suffix, slug: suffix } });
    const { tenantId: t } = otro;
    const cat = await prisma.categoria.create({ data: { tenantId: t, nombre: suffix } });
    const alm = await prisma.almacen.create({ data: { tenantId: t, nombre: suffix } });
    const vendor = await prisma.vendor.create({ data: { tenantId: t, nombre: suffix } });
    await prisma.tenantAccountingPolicy.create({ data: { tenantId: t, functionalCurrencyCode: 'CUP', updatedBy: suffix } });
    const periodo = await prisma.periodoContable.findFirstOrThrow({ where: { tenantId } });
    await prisma.periodoContable.create({ data: { tenantId: t, tipo: 'MENSUAL', estado: 'ABIERTO', fechaInicio: periodo.fechaInicio, fechaFin: periodo.fechaFin } });
    const p = await prisma.producto.create({ data: { tenantId: t, categoriaId: cat.catId, almacenId: alm.almacenId,
      vendorId: vendor.vendorId, nombre: suffix, stock: 0, precioCosto: 100, precioVenta: 150 } });
    try {
      auth.user = { ...original, tenantId: t };
      const other = expectActionSuccess(await restockProductoAction({ ...input, productoId: p.id })).data;
      expect(other.producto.id).toBe(p.id);
      expect(other.gastoCompra.gastoCompraId).not.toBe(first.gastoCompra.gastoCompraId);
      auth.user = { ...original, role: 'regularUser', tenantRole: 'dependiente', permissions: new Set<string>() } as AuthenticatedUser;
      expect(await restockProductoAction(input)).toMatchObject({ success: false, error: { code: 'FORBIDDEN' } });
      expect(await prisma.producto.findUniqueOrThrow({ where: { id } })).toMatchObject({ stock: 105 });
      expect(await prisma.restockIdempotencia.count({ where: { idempotencyKey: input.idempotencyKey } })).toBe(2);
    } finally { auth.user = original; }
  });

  it('una compra directa sin lote consumida por FIFO no se puede anular aunque quede otro stock', async () => {
    const id = await fixture();
    const original = auth.user!;
    auth.user = { ...original, role: 'regularUser', planFeatures: { 'cuentas-pagar': true, 'lotes-series': false } };
    const respuesta = await createCompraProductoAction({ facturaUrl: '', moneda: 'CUP', proveedorId: vendorId,
      numeroFactura: randomUUID(), formaPago: 'PAGO_PARCIAL', estado: 'PENDIENTE',
      items: [{ productoId: id, cantidad: 20, precioCosto: 160 }] }).finally(() => { auth.user = original; });
    const compra = expectActionSuccess(respuesta).data!;
    expect(await prisma.lote.count({ where: { tenantId, productoId: id } })).toBe(0);
    const { pvId } = await prisma.puntoDeVenta.create({ data: { tenantId, nombre: randomUUID() } });
    const venta = await prisma.venta.create({ data: { tenantId, puntoDeVentaId: pvId, cantidad: 1, total: 150,
      items: { create: { productoId: id, cantidad: 1, precioUnitario: 150, total: 150 } } }, include: { items: true } });
    await prisma.$transaction(tx => allocateFifoForVentaItem(tx, { tenantId, productoId: id, ventaItemId: venta.items[0].id, cantidad: 1 }));
    expect(await prisma.purchaseAllocation.count({ where: { tenantId, ventaItemId: venta.items[0].id } })).toBe(1);
    expect(await anularCompraProductoAction({ id: compra.compraDocumentoId })).toMatchObject({ success: false, error: { code: 'HAS_FIFO_HISTORY' } });
    expect(await prisma.compraDocumento.findUniqueOrThrow({ where: { compraDocumentoId: compra.compraDocumentoId } })).toMatchObject({ estado: 'PENDIENTE' });
    expect(await prisma.stockUbicacion.findFirst({ where: { tenantId, productoId: id } })).toMatchObject({ cantidad: 120 });
  });

  it('CPP fraccionario persiste 100.50 y reposición implícita conserva 301.50 sin truncar', async () => {
    const id = await fixture();
    await prisma.producto.update({ where: { id }, data: { stock: 1 } });
    await prisma.stockUbicacion.updateMany({ where: { tenantId, productoId: id }, data: { cantidad: 1, cantidadDisponible: 1 } });
    expectActionSuccess(await createCompraProductoAction({ facturaUrl: '', moneda: 'CUP', proveedorId: vendorId,
      numeroFactura: randomUUID(), formaPago: 'PAGO_PARCIAL', estado: 'PENDIENTE',
      items: [{ productoId: id, cantidad: 1, precioCosto: 101 }] }));
    expect(Number((await prisma.producto.findUniqueOrThrow({ where: { id } })).precioCosto)).toBe(100.5);
    const replenishment = expectActionSuccess(await restockProductoAction(request(id, 3))).data;
    expect(Number(replenishment.producto.precioCosto)).toBe(100.5);
    expect(Number(replenishment.gastoCompra.total)).toBe(301.5);
    const doc = await prisma.compraProducto.findFirstOrThrow({ where: { tenantId, productoId: id, tipoOperacion: 'RESTOCK' } });
    expect(Number(doc.precioUnitario)).toBe(100.5);
    expect(Number(doc.total)).toBe(301.5);
    expect(Number((await prisma.lote.findFirstOrThrow({ where: { tenantId, restockId: doc.compraProductoId } })).costoRestock)).toBe(100.5);
    const saldo = await prisma.stockUbicacion.findFirstOrThrow({ where: { tenantId, productoId: id } });
    expect(saldo.cantidad).toBe(5);
    expectActionSuccess(await anularRestockAction({ id: doc.compraProductoId, motivo: 'Prueba CPP decimal' }));
    expect(await prisma.producto.findUniqueOrThrow({ where: { id } })).toMatchObject({ stock: 2, precioCosto: 100.5 });
    expect(await prisma.stockUbicacion.findFirst({ where: { tenantId, productoId: id } })).toMatchObject({ cantidad: 2 });
  });

  it('precio explícito fraccionario de reposición conserva gasto y CPP exactos', async () => {
    const id = await fixture();
    const result = expectActionSuccess(await restockProductoAction({ ...request(id, 2), precioCosto: 100.25 })).data;
    expect(Number(result.gastoCompra.total)).toBe(200.5);
    expect(Number(result.producto.precioCosto)).toBe(100.0049);
  });

  it('rechaza factura de compra con precio subcentavo no representable antes de crear documentos', async () => {
    const id = await fixture(), numeroFactura = randomUUID();
    const response = await createCompraProductoAction({ facturaUrl: '', moneda: 'CUP', proveedorId: vendorId,
      numeroFactura, formaPago: 'PAGO_PARCIAL', estado: 'PENDIENTE',
      items: [{ productoId: id, cantidad: 1, precioCosto: 100.5 }] });
    expect(response).toMatchObject({ success: false, error: { code: 'VALIDATION_ERROR' } });
    expect(await prisma.compraDocumento.count({ where: { tenantId, numeroFactura } })).toBe(0);
  });

  it('ajuste de una unidad a CPP decimal conserva costo y permite reversión exacta', async () => {
    const id = await fixture();
    await prisma.producto.update({ where: { id }, data: { precioCosto: 100.5 } });
    const ajuste = expectActionSuccess(await createAjusteAction({ productoId: id, tipoUbicacion: 'almacen',
      ubicacionId: almacenId, motivo: 'PERDIDA', cantidadContada: 99 })).data;
    const doc = await prisma.ajusteInventario.findUniqueOrThrow({ where: { id: ajuste.id } });
    expect(Number(doc.costoUnitario)).toBe(100.5);
    expect(Number(doc.costoTotal)).toBe(-100.5);
    expectActionSuccess(await anularAjusteAction(ajuste.id));
    expect(await prisma.stockUbicacion.findFirst({ where: { tenantId, productoId: id } })).toMatchObject({ cantidad: 100 });
  });

  it('traslado y merma con CPP 100.50 mantienen valor documental y reversión física', async () => {
    const id = await fixture();
    await prisma.producto.update({ where: { id }, data: { precioCosto: 100.5 } });
    const dest = await prisma.almacen.create({ data: { tenantId, nombre: randomUUID() } });
    expectActionSuccess(await createTransferenciaAction({ productos: [{ productoId: id, cantidad: 1 }],
      tipoOrigen: 'almacen', origenId: almacenId, tipoDestino: 'almacen', destinoId: dest.almacenId, estado: 'COMPLETADA' }));
    const t = await prisma.transferencia.findFirstOrThrow({ where: { tenantId, productoId: id } });
    expect(Number(t.costoUnitario)).toBe(100.5); expect(Number(t.costoTotal)).toBe(100.5);
    expectActionSuccess(await updateTransferenciaAction({ transferenciaId: t.transferenciaId, productoId: id, cantidad: 2,
      tipoOrigen: 'almacen', origenId: almacenId, tipoDestino: 'almacen', destinoId: dest.almacenId }));
    expect(Number((await prisma.transferencia.findUniqueOrThrow({ where: { transferenciaId: t.transferenciaId } })).costoTotal)).toBe(201);
    expectActionSuccess(await deleteTransferenciaAction(t.transferenciaId));
    const m = expectActionSuccess(await createMermaAction({ productoId: id, cantidad: 1, almacenId, motivo: 'PERDIDA' })).data;
    expect(Number((await prisma.merma.findUniqueOrThrow({ where: { mermaId: m.mermaId } })).costoTotal)).toBe(100.5);
    expectActionSuccess(await deleteMermaAction(m.mermaId));
    expect(await prisma.stockUbicacion.findFirst({ where: { tenantId, productoId: id, ubicacionId: almacenId } })).toMatchObject({ cantidad: 100 });
  });

  it('conserva ambas reposiciones concurrentes en producto, ubicación y Kardex', async () => {
    const id = await fixture();
    const holder = new Client({ connectionString: url }), observer = new Client({ connectionString: url });
    await Promise.all([holder.connect(), observer.connect()]);
    let calls: ReturnType<typeof restockProductoAction>[] = [];
    try {
      await holder.query('BEGIN');
      await holder.query('SELECT id FROM "Producto" WHERE id = $1 FOR NO KEY UPDATE', [id]);
      calls = [restockProductoAction({ ...request(id, 20), precioCosto: 160 }),
        restockProductoAction({ ...request(id, 30), precioCosto: 230 })];
      await vi.waitFor(async () => {
        const { rows } = await observer.query(
          `SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database()
           AND wait_event_type = 'Lock' AND query LIKE '%"Producto"%'`,
        );
        expect(rows[0].n).toBe(2);
      }, { timeout: 5000 });
      await holder.query('COMMIT');
      for (const r of await Promise.all(calls)) expectActionSuccess(r);
      expect(await prisma.producto.findUniqueOrThrow({ where: { id }, select: { stock: true, precioCosto: true } }))
        .toEqual({ stock: 150, precioCosto: 134 });
      expect(await prisma.stockUbicacion.findFirst({ where: { tenantId, productoId: id }, select: { cantidad: true, cantidadDisponible: true } }))
        .toEqual({ cantidad: 150, cantidadDisponible: 150 });
      const kardex = await prisma.stockMoveLine.findMany({ where: { tenantId, productoId: id }, orderBy: { cantidad: 'asc' } });
      expect(kardex.map(m => m.cantidad)).toEqual([20, 30]);
      const lotes = await prisma.lote.findMany({ where: { tenantId, productoId: id }, orderBy: { cantidadInicial: 'asc' } });
      expect(lotes.map(l => [l.cantidadInicial, l.cantidadDisponible, Number(l.costoRestock)])).toEqual([[20,20,160],[30,30,230]]);
      expect(new Set(lotes.map(l => l.restockId)).size).toBe(2);
    } finally {
      await holder.end();
      await Promise.allSettled(calls);
      await observer.end();
    }
  });

  it('reusa el recibo tras perder la respuesta, sin duplicar saldo, gasto ni Kardex', async () => {
    const id = await fixture();
    const input = { ...request(id, 20), idempotencyKey: randomUUID() };
    const first = expectActionSuccess(await restockProductoAction(input)).data;
    const retry = expectActionSuccess(await restockProductoAction(input)).data;
    expect(retry).toEqual(first);
    expect((await prisma.producto.findUniqueOrThrow({ where: { id } })).stock).toBe(120);
    expect(await prisma.gastoCompra.count({ where: { tenantId, productoId: id } })).toBe(1);
    expect(await prisma.compraProducto.count({ where: { tenantId, productoId: id } })).toBe(1);
    expect(await prisma.stockMoveLine.count({ where: { tenantId, productoId: id } })).toBe(1);
    const compra = await prisma.compraProducto.findFirstOrThrow({ where: { tenantId, productoId: id } });
    const lotes = await prisma.lote.findMany({ where: { tenantId, productoId: id } });
    expect(lotes).toHaveLength(1);
    expect(lotes[0]).toMatchObject({ restockId: compra.compraProductoId, cantidadInicial: 20, cantidadDisponible: 20,
      monedaRestock: 'CUP', fechaVencimiento: null, createdAt: compra.fechaCompra });
    expect(Number(lotes[0].costoRestock)).toBe(100);
    const conflict = await restockProductoAction({ ...input, cantidad: 21 });
    expect(conflict).toMatchObject({ success: false, error: { code: "IDEMPOTENCIA_CONFLICTO" } });
  });

  it('conserva costo funcional ya convertido en el lote y permite su consumo y retorno FIFO', async () => {
    const id = await fixture();
    const { producto } = expectActionSuccess(await restockProductoAction({
      ...request(id, 3), tipoRestock: 'nueva_instancia', precioCosto: 240,
      moneda: 'USD', monedaOriginal: 'USD', montoOriginal: 30, tasaCambio: 24, montoConvertido: 720,
    })).data;
    const compra = await prisma.compraProducto.findFirstOrThrow({ where: { tenantId, productoId: producto.id } });
    const lote = await prisma.lote.findUniqueOrThrow({ where: { restockId: compra.compraProductoId } });
    expect(Number(lote.costoRestock)).toBe(240);
    expect(lote.monedaRestock).toBe('CUP');
    const { pvId } = await prisma.puntoDeVenta.create({ data: { tenantId, nombre: 'POS-' + randomUUID() } });
    const venta = await prisma.venta.create({ data: {
      tenantId, puntoDeVentaId: pvId, cantidad: 2, total: 600,
      items: { create: { productoId: producto.id, cantidad: 2, precioUnitario: 300, total: 600 } },
    }, include: { items: true } });
    const ventaItemId = venta.items[0].id;
    await prisma.$transaction(tx => allocateFifoForVentaItem(tx, { tenantId, productoId: producto.id, ventaItemId, cantidad: 2 }));
    expect(await prisma.purchaseAllocation.findFirst({ where: { tenantId, ventaItemId } })).toMatchObject({
      restockId: compra.compraProductoId, loteId: lote.id, cantidad: 2,
    });
    expect(await getCostoFifoVentaValorado(prisma, tenantId, venta.ventaId)).toMatchObject({ montoFuncional: 480, cantidad: 2, fuentesSinTasa: [] });
    expect(await prisma.$transaction(tx => restaurarAllocacionesFifo(tx, { tenantId, ventaItemId, cantidad: 1 })))
      .toMatchObject({ restaurado: 1, costoTotal: 240 });
    expect((await prisma.lote.findUniqueOrThrow({ where: { id: lote.id } })).cantidadDisponible).toBe(3);
  });

  it('rechaza una reposición sin política monetaria y permite reintentar tras configurarla', async () => {
    const id = await fixture();
    const input = request(id, 5);
    const policy = await prisma.tenantAccountingPolicy.delete({ where: { tenantId } });
    try {
      expect(await restockProductoAction(input)).toMatchObject({ success: false, error: { code: 'MONEDA_FUNCIONAL_NO_CONFIGURADA' } });
      expect((await prisma.producto.findUniqueOrThrow({ where: { id } })).stock).toBe(100);
      expect(await prisma.compraProducto.count({ where: { tenantId, productoId: id } })).toBe(0);
      expect(await prisma.restockIdempotencia.count({ where: { tenantId, idempotencyKey: input.idempotencyKey } })).toBe(0);
    } finally {
      await prisma.tenantAccountingPolicy.create({ data: policy });
    }
    expectActionSuccess(await restockProductoAction(input));
  });

  it('revierte saldo, gasto, CxP y recibo si PostgreSQL rechaza la creación del lote', async () => {
    const id = await fixture();
    const input = request(id, 5);
    const deudas = await prisma.cuentaPorPagar.count({ where: { tenantId } });
    const db = new Client({ connectionString: url });
    await db.connect();
    try {
      await db.query(`ALTER TABLE "Lote" ADD CONSTRAINT r01_reject_restock_test CHECK ("restockId" IS NULL) NOT VALID`);
      try {
        expect(await restockProductoAction(input)).toMatchObject({ success: false });
        expect((await prisma.producto.findUniqueOrThrow({ where: { id } })).stock).toBe(100);
        expect(await prisma.stockUbicacion.findFirst({ where: { tenantId, productoId: id } })).toMatchObject({ cantidad: 100, cantidadDisponible: 100 });
        expect(await prisma.gastoCompra.count({ where: { tenantId, productoId: id } })).toBe(0);
        expect(await prisma.compraProducto.count({ where: { tenantId, productoId: id } })).toBe(0);
        expect(await prisma.stockMoveLine.count({ where: { tenantId, productoId: id } })).toBe(0);
        expect(await prisma.cuentaPorPagar.count({ where: { tenantId } })).toBe(deudas);
        expect(await prisma.restockIdempotencia.count({ where: { tenantId, idempotencyKey: input.idempotencyKey } })).toBe(0);
      } finally {
        await db.query('ALTER TABLE "Lote" DROP CONSTRAINT r01_reject_restock_test');
      }
    } finally { await db.end(); }
    expectActionSuccess(await restockProductoAction(input));
    expect(await prisma.lote.count({ where: { tenantId, productoId: id } })).toBe(1);
  });

  it('rechaza una reposición sin clave antes de escribir', async () => {
    const id = await fixture();
    const { idempotencyKey: _, ...missingKey } = request(id, 20);
    // @ts-expect-error Simula un cliente que incumple el contrato.
    const result = await restockProductoAction(missingKey);
    expect(result).toMatchObject({ success: false, error: { code: "VALIDATION_ERROR" } });
    expect((await prisma.producto.findUniqueOrThrow({ where: { id } })).stock).toBe(100);
    expect(await prisma.gastoCompra.count({ where: { tenantId, productoId: id } })).toBe(0);
  });

  it('dos solicitudes simultáneas con la misma clave obtienen un único resultado', async () => {
    const id = await fixture();
    const input = { ...request(id, 20), idempotencyKey: randomUUID() };
    const [a, b] = (await Promise.all([restockProductoAction(input), restockProductoAction(input)]))
      .map(r => expectActionSuccess(r).data);
    expect(b).toEqual(a);
    expect((await prisma.producto.findUniqueOrThrow({ where: { id } })).stock).toBe(120);
    expect(await prisma.gastoCompra.count({ where: { tenantId, productoId: id } })).toBe(1);
    expect(await prisma.stockMoveLine.count({ where: { tenantId, productoId: id } })).toBe(1);
    expect(await prisma.lote.count({ where: { tenantId, productoId: id } })).toBe(1);
  });
});

describe('RESTOCK con moneda funcional USD — PostgreSQL', () => {
  const nombre = 'restock-usd-' + randomUUID();
  let tenantId: string, categoriaId: string, almacenId: string, vendorId: string, cuentaId: string;
  beforeAll(async () => {
    const [identity] = await prisma.$queryRaw<Array<{ databaseName: string; roleName: string; serverPort: number }>>`
      SELECT current_database() AS "databaseName", current_user AS "roleName", inet_server_port() AS "serverPort"`;
    assertDisposableDatabaseIdentity(identity, process.env);
    ({ tenantId } = await prisma.tenant.create({ data: { nombre, slug: nombre } }));
    await prisma.moneda.upsert({ where: { codigo: 'CUP' }, create: { codigo: 'CUP', nombre: 'Peso', simbolo: '$' }, update: {} });
    await prisma.moneda.upsert({ where: { codigo: 'USD' }, create: { codigo: 'USD', nombre: 'Dólar', simbolo: '$' }, update: {} });
    await prisma.tenantAccountingPolicy.create({ data: { tenantId, functionalCurrencyCode: 'USD', updatedBy: nombre } });
    const now = new Date(), year = now.getUTCFullYear(), month = now.getUTCMonth();
    await prisma.periodoContable.create({ data: { tenantId, tipo: 'MENSUAL', estado: 'ABIERTO',
      fechaInicio: new Date(Date.UTC(year, month, 1)), fechaFin: new Date(Date.UTC(year, month + 1, 1) - 1) } });
    ({ catId: categoriaId } = await prisma.categoria.create({ data: { tenantId, nombre } }));
    ({ almacenId } = await prisma.almacen.create({ data: { tenantId, nombre } }));
    ({ vendorId } = await prisma.vendor.create({ data: { tenantId, nombre } }));
    ({ cuentaId } = await prisma.cuentaBancaria.create({ data: { tenantId, nombreBanco: nombre,
      numeroCuenta: nombre, tipoCuenta: 'EFECTIVO', moneda: 'USD', saldo: 5000 } }));
    await prisma.tipoPago.create({ data: { tenantId, nombre, cuentaDefecto: cuentaId } });
    const { userId } = await prisma.user.create({ data: { name: nombre, email: nombre + '@test.local', password: 'fixture' } });
    auth.user = { userId, tenantId, name: nombre, email: nombre + '@test.local', role: 'admin',
      tenantRole: 'manager', isActive: true, planFeatures: { 'cuentas-pagar': true } };
  });
  afterAll(() => prisma.$disconnect());
  async function request() {
    const { id } = await prisma.producto.create({ data: { tenantId, categoriaId, almacenId, vendorId,
      nombre, precioCosto: 100, precioVenta: 150, stock: 10 } });
    await prisma.stockUbicacion.create({ data: { tenantId, productoId: id, tipoUbicacion: 'almacen',
      ubicacionId: almacenId, cantidad: 10, cantidadDisponible: 10 } });
    return { productoId: id, cantidad: 2, precioCosto: 50, idempotencyKey: randomUUID() };
  }
  async function saldo(id = cuentaId) { return (await prisma.cuentaBancaria.findUniqueOrThrow({ where: { cuentaId: id } })).saldo; }
  const fx = { moneda: 'CUP', monedaOriginal: 'CUP', montoOriginal: 10000, tasaCambio: 0.01, montoConvertido: 100 };
  it.each(['sumar_stock', 'nueva_instancia'] as const)('conserva evidencia exacta anterior/posterior para reversión %s', async (tipoRestock) => {
    const input = { ...await request(), tipoRestock, formaPago: 'PAGO_PARCIAL' as const, precioVenta: 180 };
    const original = await prisma.producto.findUniqueOrThrow({ where: { id: input.productoId } });
    const result = expectActionSuccess(await restockProductoAction(input)).data;
    const producto = await prisma.producto.findUniqueOrThrow({ where: { id: result.producto.id } });
    const compra = await prisma.compraProducto.findFirstOrThrow({ where: { tenantId, productoId: producto.id } });
    const movimiento = await prisma.stockMoveLine.findFirstOrThrow({ where: { tenantId, origenId: compra.gastoCompraId! } });
    const [row] = await prisma.$queryRaw<Array<{ snapshot: unknown }>>`
      SELECT to_jsonb(l)->'restockReversalSnapshot' AS snapshot FROM "Lote" l
      WHERE l."tenantId" = ${tenantId} AND l."restockId" = ${compra.compraProductoId}`;
    const detalle = await prisma.stockUbicacionDetalle.findFirstOrThrow({ where: { tenantId, productoId: producto.id, ubicacionHijaId: movimiento.ubicacionHijaId! } });
    expect(row.snapshot).toEqual({
      version: 1, sourceProductId: original.id, movimientoId: movimiento.id,
      ubicacionId: almacenId, ubicacionHijaId: movimiento.ubicacionHijaId,
      hoja: { id: detalle.id, cantidad: detalle.cantidad, reservada: detalle.cantidadReservada, disponible: detalle.cantidadDisponible, updatedAt: detalle.updatedAt.toISOString() },
      before: tipoRestock === 'nueva_instancia' ? null : { stock: 10, precioCosto: 100, precioVenta: 150 },
      after: { stock: producto.stock, precioCosto: producto.precioCosto, precioVenta: producto.precioVenta,
        updatedAt: producto.updatedAt.toISOString(), unidadId: producto.unidadId, productoPadreId: producto.productoPadreId },
    });
    expect(movimiento.ubicacionHijaId).toBeTruthy();
    expect(await prisma.stockUbicacionDetalle.findFirst({ where: { tenantId, productoId: producto.id, ubicacionHijaId: movimiento.ubicacionHijaId! } }))
      .toMatchObject({ cantidad: tipoRestock === 'nueva_instancia' ? 2 : 12 });
    expect(expectActionSuccess(await restockProductoAction(input)).data).toEqual(result);
    expect(await prisma.lote.count({ where: { tenantId, restockId: compra.compraProductoId } })).toBe(1);
  });

  describe('preflight de reversión RESTOCK', () => {
    async function compraFixture(tipoRestock: 'sumar_stock' | 'nueva_instancia' = 'sumar_stock', pagada = false) {
      const input = { ...await request(), tipoRestock, formaPago: pagada ? 'PAGO_COMPLETO' as const : 'PAGO_PARCIAL' as const, cuentaId };
      const { producto } = expectActionSuccess(await restockProductoAction(input)).data;
      return prisma.compraProducto.findFirstOrThrow({ where: { tenantId, productoId: producto.id } });
    }
    const validar = (id: string, tenant = tenantId) => prisma.$transaction(tx => comprobarElegibilidadRestock(tx, tenant, id));
    const noEligible = { code: 'RESTOCK_NOT_REVERSIBLE' };

    const anular = (compraId: string, tenant = tenantId) => anularRestockInterno({ tenantId: tenant, compraId, userId: auth.user!.userId, motivo: 'Prueba de corrección' });
    it.each(['sumar_stock', 'nueva_instancia'] as const)('compensa exactamente stock, precio, lote, gasto y CxP sin borrar enlaces %s', async tipo => {
      const compra = await compraFixture(tipo);
      const antes = await saldo();
      const resultado = await anular(compra.compraProductoId);
      expect(resultado).toEqual({ id: compra.compraProductoId, estado: 'ANULADA' });
      const producto = await prisma.producto.findUniqueOrThrow({ where: { id: compra.productoId } });
      expect(producto.stock).toBe(tipo === 'nueva_instancia' ? 0 : 10);
      if (tipo === 'sumar_stock') expect(producto).toMatchObject({ precioCosto: 100, precioVenta: 150 });
      const kardex = await prisma.stockMoveLine.findMany({ where: { tenantId, origenId: compra.gastoCompraId! }, orderBy: { secuencia: 'asc' } });
      expect(kardex.map(m => [m.cantidad, Number(m.costoUnitario), m.ubicacionHijaId])).toEqual([
        [2,50,kardex[0].ubicacionHijaId],[-2,50,kardex[0].ubicacionHijaId],
      ]);
      expect(await prisma.stockUbicacion.findFirst({ where: { tenantId, productoId: producto.id } })).toMatchObject({ cantidad: producto.stock, cantidadDisponible: producto.stock });
      expect(await prisma.stockUbicacionDetalle.findFirst({ where: { tenantId, productoId: producto.id, ubicacionHijaId: kardex[0].ubicacionHijaId! } })).toMatchObject({ cantidad: producto.stock, cantidadDisponible: producto.stock });
      expect(await prisma.lote.findUniqueOrThrow({ where: { restockId: compra.compraProductoId } })).toMatchObject({ cantidadInicial: 2, cantidadDisponible: 0 });
      const gastoAnulado = await prisma.gastoCompra.findUniqueOrThrow({ where: { gastoCompraId: compra.gastoCompraId! } });
      expect({ ...gastoAnulado, total: Number(gastoAnulado.total) }).toMatchObject({ deletedAt: expect.any(Date), total: 100 });
      const deuda = await prisma.cuentaPorPagar.findUniqueOrThrow({ where: { cuentaPorPagarId: compra.cuentaPorPagarId! } });
      expect(deuda.deletedAt).toBeInstanceOf(Date);
      expect(Number(deuda.montoDeuda)).toBe(100);
      expect(Number(deuda.montoPagado)).toBe(0);
      expect(await prisma.compraProducto.findUniqueOrThrow({ where: { compraProductoId: compra.compraProductoId } }))
        .toMatchObject({ estado: 'ANULADA', gastoCompraId: compra.gastoCompraId, cuentaPorPagarId: compra.cuentaPorPagarId, deletedAt: null });
      await expect(prisma.cuentaPorPagar.update({ where: { cuentaPorPagarId: compra.cuentaPorPagarId! }, data: { deletedAt: null } })).rejects.toThrow();
      await expect(prisma.gastoCompra.update({ where: { gastoCompraId: compra.gastoCompraId! }, data: { deletedAt: null } })).rejects.toThrow();
      await expect(prisma.lote.update({ where: { restockId: compra.compraProductoId }, data: { cantidadDisponible: 2 } })).rejects.toThrow();

      expect(await saldo()).toBe(antes);
      expect(await anular(compra.compraProductoId)).toEqual(resultado);
      expect(await prisma.stockMoveLine.count({ where: { tenantId, origenId: compra.gastoCompraId! } })).toBe(2);
      await expect(prisma.compraProducto.update({ where: { compraProductoId: compra.compraProductoId }, data: { estado: 'PENDIENTE' } })).rejects.toThrow();
    });

    it('la acción exige permiso, conserva historial y certifica reversión real en el diagnóstico', async () => {
      const compra = await compraFixture();
      const user = auth.user!;
      auth.user = { ...user, role: 'regularUser', permissions: new Set() };
      try {
        expect(await anularRestockAction({ id: compra.compraProductoId, motivo: 'Prueba' })).toMatchObject({ success: false, error: { code: 'FORBIDDEN' } });
      } finally { auth.user = user; }
      expect(await anularRestockAction({ id: compra.compraProductoId, motivo: 'Prueba' })).toMatchObject({ success: true });
      const history = expectActionSuccess(await getRestockHistoryAction({ productoId: compra.productoId })).data;
      expect(history.history).toEqual(expect.arrayContaining([expect.objectContaining({
        compraRestockId: compra.compraProductoId, estadoRestock: 'ANULADA', puedeAnular: false,
      })]));
      expect(history.summary.totalQuantityAdded).toBe(0);
      const db = new URL(url);
      const report = JSON.parse(execFileSync('psql', ['-XAtq', '-v', 'ON_ERROR_STOP=1', '-v', 'tenant_id=' + tenantId,
        '-f', 'scripts/ops/inventory-reconciliation.sql'], { encoding: 'utf8', env: {
        NODE_ENV: "test", PATH: process.env.PATH, PGHOST: db.hostname, PGPORT: db.port, PGUSER: decodeURIComponent(db.username),
        PGDATABASE: decodeURIComponent(db.pathname.slice(1)), ...(db.password ? { PGPASSWORD: decodeURIComponent(db.password) } : {}),
      } }));
      expect(report.reposiciones).toEqual(expect.arrayContaining([expect.objectContaining({
        compra_id: compra.compraProductoId, reversion_certificada: true, alertas: [],
      })]));
    });

    it('no acepta compensar otra hoja aunque coincidan el agregado y Kardex', async () => {
      const input = await request();
      const general = await prisma.ubicacion.findFirstOrThrow({ where: { tenantId, almacenId, nombre: 'General', tipo: 'HOJA' } });
      const otra = await prisma.ubicacion.create({ data: { tenantId, almacenId, nombre: randomUUID(), tipo: 'HOJA' } });
      await prisma.stockUbicacionDetalle.createMany({ data: [
        { tenantId, productoId: input.productoId, almacenId, ubicacionHijaId: general.id, cantidad: 6, cantidadDisponible: 6 },
        { tenantId, productoId: input.productoId, almacenId, ubicacionHijaId: otra.id, cantidad: 4, cantidadDisponible: 4 },
      ] });
      const { producto } = expectActionSuccess(await restockProductoAction({ ...input, formaPago: 'PAGO_PARCIAL' })).data;
      const compra = await prisma.compraProducto.findFirstOrThrow({ where: { tenantId, productoId: producto.id } });
      await expect(prisma.$transaction(async tx => {
        const movimiento = await tx.stockMoveLine.findFirstOrThrow({ where: { tenantId, origenId: compra.gastoCompraId! } });
        const now = new Date();
        await tx.stockUbicacion.updateMany({ where: { tenantId, productoId: producto.id }, data: { cantidad: 10, cantidadDisponible: 10 } });
        await tx.stockUbicacionDetalle.updateMany({ where: { tenantId, productoId: producto.id, ubicacionHijaId: otra.id }, data: { cantidad: 2, cantidadDisponible: 2 } });
        await tx.producto.update({ where: { id: producto.id }, data: { stock: 10, precioCosto: 100, precioVenta: 150 } });
        await revertirMovimientoKardex(tx, { ...movimiento, costoUnitario: movimiento.costoUnitario.toNumber(), tipoOrigen: 'COMPRA', creadoPorId: auth.user!.userId, createdAt: now });
        await tx.lote.update({ where: { restockId: compra.compraProductoId }, data: { cantidadDisponible: 0 } });
        await tx.cuentaPorPagar.update({ where: { cuentaPorPagarId: compra.cuentaPorPagarId! }, data: { deletedAt: now } });
        await tx.gastoCompra.update({ where: { gastoCompraId: compra.gastoCompraId! }, data: { deletedAt: now } });
        await tx.compraProducto.update({ where: { compraProductoId: compra.compraProductoId }, data: { estado: 'ANULADA' } });
      })).rejects.toThrow(/23514/);
      await anular(compra.compraProductoId);
      expect(await prisma.stockUbicacionDetalle.findMany({ where: { tenantId, productoId: producto.id }, select: { ubicacionHijaId: true, cantidad: true } }))
        .toEqual(expect.arrayContaining([{ ubicacionHijaId: general.id, cantidad: 6 }, { ubicacionHijaId: otra.id, cantidad: 4 }]));
    });

    it('la barrera SQL rechaza una compensación ficticia aun con lote y finanzas retirados', async () => {
      const compra = await compraFixture();
      await expect(prisma.$transaction(async tx => {
        const movimiento = await tx.stockMoveLine.findFirstOrThrow({ where: { tenantId, origenId: compra.gastoCompraId! } });
        const now = new Date();
        await revertirMovimientoKardex(tx, { ...movimiento, costoUnitario: movimiento.costoUnitario.toNumber(), tipoOrigen: 'COMPRA', creadoPorId: auth.user!.userId, createdAt: now });
        await tx.lote.update({ where: { restockId: compra.compraProductoId }, data: { cantidadDisponible: 0 } });
        await tx.cuentaPorPagar.update({ where: { cuentaPorPagarId: compra.cuentaPorPagarId! }, data: { deletedAt: now } });
        await tx.gastoCompra.update({ where: { gastoCompraId: compra.gastoCompraId! }, data: { deletedAt: now } });
        // No se registra el delta físico ni se restauran precios.
        await tx.compraProducto.update({ where: { compraProductoId: compra.compraProductoId }, data: { estado: 'ANULADA' } });
      })).rejects.toThrow(/23514/);
      expect(await prisma.compraProducto.findUniqueOrThrow({ where: { compraProductoId: compra.compraProductoId } })).toEqual(compra);
      expect(await prisma.stockMoveLine.count({ where: { tenantId, origenId: compra.gastoCompraId! } })).toBe(1);
    });

    it('no permite liquidar el gasto anulado ni lo cuenta como deuda activa', async () => {
      const compra = await compraFixture();
      const antes = await saldo();
      await anular(compra.compraProductoId);
      expect(await prisma.cuentaPorPagar.count({ where: { tenantId, cuentaPorPagarId: compra.cuentaPorPagarId!, deletedAt: null } })).toBe(0);
      await expect(prisma.$transaction(tx => applyPagoGastoWorkflow(tx, { tenantId, tipoGasto: 'compra',
        referenciaId: compra.gastoCompraId!, gastoCompraId: compra.gastoCompraId!, cuentaPorPagarId: compra.cuentaPorPagarId!,
        cuentaId, reconciliadoPor: auth.user!.userId, descripcion: 'Pago posterior', monto: 1, moneda: 'CUP' })))
        .rejects.toMatchObject({ code: 'REFERENCIA_NO_ENCONTRADA' });
      expect(await saldo()).toBe(antes);
    });

    it('rechaza anulación real al cerrar el período de origen', async () => {
      const compra = await compraFixture();
      const periodo = await prisma.periodoContable.findFirstOrThrow({ where: { tenantId, estado: 'ABIERTO' } });
      await prisma.periodoContable.update({ where: { periodoId: periodo.periodoId }, data: { estado: 'CERRADO' } });
      try {
        await expect(anular(compra.compraProductoId)).rejects.toMatchObject({ code: 'PERIODO_CERRADO' });
        expect((await prisma.producto.findUniqueOrThrow({ where: { id: compra.productoId } })).stock).toBe(12);
        expect(await prisma.compraProducto.findUniqueOrThrow({ where: { compraProductoId: compra.compraProductoId } })).toEqual(compra);
      } finally { await prisma.periodoContable.update({ where: { periodoId: periodo.periodoId }, data: { estado: 'ABIERTO' } }); }
    });

    it('dos anulaciones simultáneas no duplican efectos', async () => {
      const compra = await compraFixture();
      const resultados = await Promise.all([anular(compra.compraProductoId), anular(compra.compraProductoId)]);
      expect(resultados[0]).toEqual(resultados[1]);
      expect((await prisma.producto.findUniqueOrThrow({ where: { id: compra.productoId } })).stock).toBe(10);
      expect(await prisma.stockMoveLine.count({ where: { tenantId, origenId: compra.gastoCompraId! } })).toBe(2);
    });

    it('el fallo tardío de persistencia revierte toda la compensación', async () => {
      const compra = await compraFixture();
      const before = await prisma.producto.findUniqueOrThrow({ where: { id: compra.productoId } });
      const db = new Client({ connectionString: url }); await db.connect();
      try {
        await db.query(`ALTER TABLE "CompraProducto" ADD CONSTRAINT r01_reject_void_test CHECK (estado <> 'ANULADA') NOT VALID`);
        try {
          await expect(anular(compra.compraProductoId)).rejects.toThrow();
          expect(await prisma.producto.findUniqueOrThrow({ where: { id: compra.productoId } })).toEqual(before);
          expect(await prisma.stockUbicacion.findFirst({ where: { tenantId, productoId: compra.productoId } })).toMatchObject({ cantidad: 12, cantidadDisponible: 12 });
          expect(await prisma.lote.findUniqueOrThrow({ where: { restockId: compra.compraProductoId } })).toMatchObject({ cantidadDisponible: 2 });
          expect(await prisma.gastoCompra.findUniqueOrThrow({ where: { gastoCompraId: compra.gastoCompraId! } })).toMatchObject({ deletedAt: null });
          expect(await prisma.cuentaPorPagar.findUniqueOrThrow({ where: { cuentaPorPagarId: compra.cuentaPorPagarId! } })).toMatchObject({ deletedAt: null });
          expect(await prisma.stockMoveLine.count({ where: { tenantId, origenId: compra.gastoCompraId! } })).toBe(1);
          expect(await prisma.compraProducto.findUniqueOrThrow({ where: { compraProductoId: compra.compraProductoId } })).toEqual(compra);
        } finally { await db.query('ALTER TABLE "CompraProducto" DROP CONSTRAINT r01_reject_void_test'); }
      } finally { await db.end(); }
      expect(await anular(compra.compraProductoId)).toEqual({ id: compra.compraProductoId, estado: 'ANULADA' });
    });

    it.each(['sumar_stock', 'nueva_instancia'] as const)('acepta solo la reposición íntegra, pendiente y sin efectos posteriores %s', async tipo => {
      const compra = await compraFixture(tipo);
      const antes = await prisma.producto.findUniqueOrThrow({ where: { id: compra.productoId } });
      expect((await validar(compra.compraProductoId)).compra.compraProductoId).toBe(compra.compraProductoId);
      expect(await prisma.producto.findUniqueOrThrow({ where: { id: compra.productoId } })).toEqual(antes);
      expect(await prisma.compraProducto.findUniqueOrThrow({ where: { compraProductoId: compra.compraProductoId } })).toEqual(compra);
    });

    it('no revela compras de otro tenant', async () => {
      const compra = await compraFixture();
      await expect(validar(compra.compraProductoId, randomUUID())).rejects.toMatchObject({ code: 'NOT_FOUND' });
    });

    it('rechaza pago completo y deuda parcialmente liquidada', async () => {
      const pagada = await compraFixture('sumar_stock', true);
      await expect(validar(pagada.compraProductoId)).rejects.toMatchObject(noEligible);
      const compra = await compraFixture();
      await prisma.cuentaPorPagar.update({ where: { cuentaPorPagarId: compra.cuentaPorPagarId! },
        data: { montoPagado: 1, saldoPendiente: 99, estado: 'PARCIAL' } });
      await expect(validar(compra.compraProductoId)).rejects.toMatchObject(noEligible);
    });

    it('rechaza compra histórica sin snapshot, incluso si tiene lote íntegro', async () => {
      const input = await request();
      const compra = await prisma.compraProducto.create({ data: { tenantId, productoId: input.productoId, proveedorId: vendorId,
        numeroFactura: '', facturaUrl: '', cantidad: 2, precioUnitario: 50, total: 100, formaPago: 'PAGO_PARCIAL', estado: 'PENDIENTE', tipoOperacion: 'RESTOCK' } });
      await prisma.lote.create({ data: { tenantId, productoId: input.productoId, restockId: compra.compraProductoId,
        codigo: randomUUID(), cantidadInicial: 2, cantidadDisponible: 2, monedaRestock: 'USD', costoRestock: 50 } });
      await expect(validar(compra.compraProductoId)).rejects.toMatchObject(noEligible);
    });

    it('rechaza precio editado y reserva aunque exista stock disponible suficiente', async () => {
      const editada = await compraFixture();
      await prisma.producto.update({ where: { id: editada.productoId }, data: { precioCosto: 99 } });
      await expect(validar(editada.compraProductoId)).rejects.toMatchObject(noEligible);
      const reservada = await compraFixture();
      await prisma.stockUbicacion.updateMany({ where: { tenantId, productoId: reservada.productoId },
        data: { cantidadReservada: 1, cantidadDisponible: 11 } });
      await expect(validar(reservada.compraProductoId)).rejects.toMatchObject(noEligible);
    });

    it('rechaza dos escrituras de stock que dejan el saldo neto original', async () => {
      const compra = await compraFixture();
      for (const delta of [-1, 1]) await prisma.stockUbicacion.updateMany({ where: { tenantId, productoId: compra.productoId },
        data: { cantidad: { increment: delta }, cantidadDisponible: { increment: delta } } });
      await expect(validar(compra.compraProductoId)).rejects.toMatchObject(noEligible);
    });

    it('rechaza una venta incluso después de restaurar la asignación FIFO', async () => {
      const compra = await compraFixture('nueva_instancia');
      const { pvId } = await prisma.puntoDeVenta.create({ data: { tenantId, nombre: randomUUID() } });
      const venta = await prisma.venta.create({ data: { tenantId, puntoDeVentaId: pvId, cantidad: 1, total: 150,
        items: { create: { productoId: compra.productoId, cantidad: 1, precioUnitario: 150, total: 150 } } }, include: { items: true } });
      const ventaItemId = venta.items[0].id;
      await prisma.$transaction(tx => allocateFifoForVentaItem(tx, { tenantId, productoId: compra.productoId, ventaItemId, cantidad: 1 }));
      await expect(validar(compra.compraProductoId)).rejects.toMatchObject(noEligible);
      await prisma.$transaction(tx => restaurarAllocacionesFifo(tx, { tenantId, ventaItemId, cantidad: 1 }));
      expect(await prisma.purchaseAllocation.count({ where: { tenantId, restockId: compra.compraProductoId } })).toBe(0);
      await expect(validar(compra.compraProductoId)).rejects.toMatchObject(noEligible);
    });

    it('acepta deuda extranjera con evidencia válida y rechaza huella alterada', async () => {
      const input = { ...await request(), ...fx, formaPago: 'PAGO_PARCIAL' as const };
      const { producto } = expectActionSuccess(await restockProductoAction(input)).data;
      const compra = await prisma.compraProducto.findFirstOrThrow({ where: { tenantId, productoId: producto.id } });
      expect((await validar(compra.compraProductoId)).compra.compraProductoId).toBe(compra.compraProductoId);
      await prisma.cuentaPorPagar.update({ where: { cuentaPorPagarId: compra.cuentaPorPagarId! },
        data: { fxEvidenceFingerprint: '0'.repeat(64) } });
      await expect(validar(compra.compraProductoId)).rejects.toMatchObject(noEligible);
    });

    it('espera una liquidación concurrente y rechaza el estado confirmado', async () => {
      const compra = await compraFixture();
      const holder = new Client({ connectionString: url }), observer = new Client({ connectionString: url });
      await Promise.all([holder.connect(), observer.connect()]);
      let pending: ReturnType<typeof validar> | undefined;
      try {
        await holder.query('BEGIN');
        await holder.query(`UPDATE "CuentaPorPagar" SET "montoPagado" = 1, "saldoPendiente" = 99, estado = 'PARCIAL'
          WHERE "tenantId" = $1 AND "cuentaPorPagarId" = $2`, [tenantId, compra.cuentaPorPagarId]);
        pending = validar(compra.compraProductoId);
        const outcome = pending.catch(error => error);
        await vi.waitFor(async () => {
          const { rows } = await observer.query(`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database()
             AND wait_event_type = 'Lock' AND query LIKE '%"CuentaPorPagar"%'`);
          expect(rows[0].n).toBeGreaterThan(0);
        }, { timeout: 3000 });
        await holder.query('COMMIT');
        expect(await outcome).toMatchObject(noEligible);
      } finally {
        await holder.end();
        await Promise.allSettled(pending ? [pending] : []);
        await observer.end();
      }
    });

    it('espera una mutación concurrente de saldo y valida la versión confirmada', async () => {
      const compra = await compraFixture();
      const holder = new Client({ connectionString: url }), observer = new Client({ connectionString: url });
      await Promise.all([holder.connect(), observer.connect()]);
      let pending: ReturnType<typeof validar> | undefined;
      try {
        await holder.query('BEGIN');
        await holder.query('UPDATE "StockUbicacion" SET "cantidadReservada" = 1, "cantidadDisponible" = 11 WHERE "tenantId" = $1 AND "productoId" = $2', [tenantId, compra.productoId]);
        pending = validar(compra.compraProductoId);
        const outcome = pending.catch(error => error);
        await vi.waitFor(async () => {
          const { rows } = await observer.query(`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database()
             AND wait_event_type = 'Lock' AND query LIKE '%"StockUbicacion"%'`);
          expect(rows[0].n).toBeGreaterThan(0);
        }, { timeout: 3000 });
        await holder.query('COMMIT');
        expect(await outcome).toMatchObject(noEligible);
      } finally {
        await holder.end();
        await Promise.allSettled(pending ? [pending] : []);
        await observer.end();
      }
    });
  });

  describe.each(['sumar_stock', 'nueva_instancia'] as const)('estado de pago RESTOCK: %s', (tipoRestock) => {
    it('crédito sin estado explícito crea compra pendiente y deuda única', async () => {
      const input = { ...await request(), tipoRestock, formaPago: 'PAGO_PARCIAL' as const };
      const antes = await saldo();
      const first = expectActionSuccess(await restockProductoAction(input)).data;
      const compra = await prisma.compraProducto.findFirstOrThrow({ where: { tenantId, productoId: first.producto.id } });
      const deuda = await prisma.cuentaPorPagar.findUniqueOrThrow({ where: { gastoCompraId: first.gastoCompra.gastoCompraId } });
      expect(compra).toMatchObject({ formaPago: 'PAGO_PARCIAL', estado: 'PENDIENTE', cuentaPorPagarId: deuda.cuentaPorPagarId });
      expect(deuda).toMatchObject({ estado: 'PENDIENTE' });
      expect(Number(deuda.saldoPendiente)).toBe(100);
      expect(await saldo()).toBe(antes);
      expect(expectActionSuccess(await restockProductoAction(input)).data).toEqual(first);
      expect(await prisma.cuentaPorPagar.count({ where: { tenantId, gastoCompraId: first.gastoCompra.gastoCompraId } })).toBe(1);
    });

    it.each([
      { formaPago: 'PAGO_PARCIAL', estado: 'PAGADA' },
      { formaPago: 'PAGO_COMPLETO', estado: 'PENDIENTE' },
      { formaPago: undefined, estado: 'PENDIENTE' },
    ] as const)('rechaza estado contradictorio $formaPago/$estado antes de efectos', async (payment) => {
      const input = { ...await request(), tipoRestock, cuentaId, ...payment };
      const antes = await saldo();
      const snapshot = () => Promise.all([
        prisma.producto.count({ where: { tenantId } }),
        prisma.stockUbicacion.count({ where: { tenantId } }),
        prisma.compraProducto.count({ where: { tenantId } }),
        prisma.gastoCompra.count({ where: { tenantId } }),
        prisma.cuentaPorPagar.count({ where: { tenantId } }),
        prisma.reconciliacionGasto.count({ where: { tenantId } }),
        prisma.stockMoveLine.count({ where: { tenantId } }),
        prisma.lote.count({ where: { tenantId } }),
      ]);
      const counts = await snapshot();
      expect(await restockProductoAction(input)).toMatchObject({ success: false, error: { code: 'INCONSISTENT_PAYMENT_STATE' } });
      expect(await snapshot()).toEqual(counts);
      expect((await prisma.producto.findUniqueOrThrow({ where: { id: input.productoId } })).stock).toBe(10);
      expect(await prisma.stockUbicacion.findFirst({ where: { tenantId, productoId: input.productoId } }))
        .toMatchObject({ cantidad: 10, cantidadDisponible: 10 });
      expect(await saldo()).toBe(antes);
      expect(await prisma.restockIdempotencia.count({ where: { tenantId, idempotencyKey: input.idempotencyKey } })).toBe(0);
    });

    it('sin modalidad ni estado conserva pago completo conciliado', async () => {
      const input = { ...await request(), tipoRestock, cuentaId };
      const antes = await saldo();
      const { producto, gastoCompra } = expectActionSuccess(await restockProductoAction(input)).data;
      const compra = await prisma.compraProducto.findFirstOrThrow({ where: { tenantId, productoId: producto.id } });
      expect(compra).toMatchObject({ formaPago: 'PAGO_COMPLETO', estado: 'PAGADA', cuentaPorPagarId: null });
      expect(await prisma.reconciliacionGasto.count({ where: { tenantId, gastoCompraId: gastoCompra.gastoCompraId, estado: 'PAGADA' } })).toBe(1);
      expect(await saldo()).toBe(antes - 100);
    });
  });

  it.each([false, true])('deuda parcial en USD, moneda extranjera=%s', async (foreign) => {
    const input = { ...await request(), ...(foreign ? fx : {}), formaPago: 'PAGO_PARCIAL' as const, estado: 'PENDIENTE' as const };
    const { gastoCompra } = expectActionSuccess(await restockProductoAction(input)).data;
    const deuda = await prisma.cuentaPorPagar.findUniqueOrThrow({ where: { gastoCompraId: gastoCompra.gastoCompraId } });
    expect(deuda).toMatchObject({ moneda: foreign ? 'CUP' : 'USD',
      monedaOriginal: foreign ? 'CUP' : 'USD', monedaFuncional: 'USD', fxEvidenceFingerprint: expect.any(String) });
    expect(Number(deuda.montoDeuda)).toBe(foreign ? 10000 : 100);
    expect(Number(deuda.montoDeudaFuncional)).toBe(100);
    expect(Number(deuda.tasaCambio)).toBe(foreign ? 0.01 : 1);
    expect(verifyAppliedFxEvidence({ ...deuda, originalAmount: Number(deuda.montoDeuda),
      originalCurrency: deuda.moneda, functionalCurrency: deuda.monedaFuncional!, convertedAmount: Number(deuda.montoDeudaFuncional),
      exchangeRate: Number(deuda.tasaCambio) })).toBe(true);
  });
  it.each([false, true])('pago completo desde cuenta USD, moneda extranjera=%s', async (foreign) => {
    const input = { ...await request(), ...(foreign ? fx : {}), cuentaId, formaPago: 'PAGO_COMPLETO' as const };
    const antes = await saldo();
    const { gastoCompra } = expectActionSuccess(await restockProductoAction(input)).data;
    const pago = await prisma.reconciliacionGasto.findFirstOrThrow({ where: { tenantId, gastoCompraId: gastoCompra.gastoCompraId } });
    expect(pago).toMatchObject({ moneda: foreign ? 'CUP' : 'USD', monedaBanco: 'USD',
      functionalCurrency: 'USD', fxEvidenceFingerprint: expect.any(String) });
    expect(Number(pago.monto)).toBe(foreign ? 10000 : 100);
    expect(Number(pago.montoConvertido)).toBe(100);
    expect(Number(pago.montoBanco)).toBe(100);
    expect(verifyAppliedFxEvidence({ ...pago, originalAmount: Number(pago.monto), originalCurrency: pago.moneda,
      functionalCurrency: pago.functionalCurrency!, convertedAmount: Number(pago.montoConvertido),
      exchangeRate: Number(pago.tasaCambio) })).toBe(true);
    const evento = await prisma.$transaction(tx => construirEventoLiquidacion(tx, { tenantId, userId: auth.user!.userId },
      { tipo: 'PAGO_CXP', reconciliacion: pago, treasuryAccountType: 'EFECTIVO' }));
    expect(evento).toMatchObject({ moneda: foreign ? 'CUP' : 'USD', monedaFuncional: 'USD', medioCobro: 'CAJA',
      fxEvidenceFingerprint: pago.fxEvidenceFingerprint });
    expect(Number(evento.montoFuncional)).toBe(100);
    expect(await saldo()).toBe(antes - 100);
    expectActionSuccess(await restockProductoAction(input));
    expect(await saldo()).toBe(antes - 100);
  });
  it.each(['PAGO_PARCIAL', 'PAGO_COMPLETO'] as const)('rechaza FX contrario al costo persistido: %s', async (formaPago) => {
    const input = { ...await request(), ...fx, montoOriginal: 20000, montoConvertido: 200, formaPago, cuentaId };
    expect(await restockProductoAction(input)).toMatchObject({ success: false, error: { code: 'INCONSISTENT_CONVERSION' } });
    expect((await prisma.producto.findUniqueOrThrow({ where: { id: input.productoId } })).stock).toBe(10);
    expect(await prisma.gastoCompra.count({ where: { tenantId, productoId: input.productoId } })).toBe(0);
  });
  it('rechaza moneda extranjera sin tasa ni monto original', async () => {
    const input = { ...await request(), monedaOriginal: 'CUP', formaPago: 'PAGO_PARCIAL' as const };
    expect(await restockProductoAction(input)).toMatchObject({ success: false, error: { code: 'FX_EVIDENCE_REQUIRED' } });
    expect(await prisma.compraProducto.count({ where: { tenantId, productoId: input.productoId } })).toBe(0);
  });
  it.each([
    { ...fx, montoOriginal: 10000.4, montoConvertido: 100.004, code: 'INCONSISTENT_CONVERSION' },
    { ...fx, moneda: 'XXX', monedaOriginal: 'XXX', code: 'FX_CURRENCY_INVALID' },
  ])('rechaza diferencia subcentavo o moneda inexistente: $code', async ({ code, ...conversion }) => {
    const input = { ...await request(), ...conversion, formaPago: 'PAGO_PARCIAL' as const };
    expect(await restockProductoAction(input)).toMatchObject({ success: false, error: { code } });
    expect(await prisma.gastoCompra.count({ where: { tenantId, productoId: input.productoId } })).toBe(0);
  });

  it('no descuenta una cuenta ajena ni una cuenta de moneda distinta 1:1', async () => {
    const otro = await prisma.tenant.create({ data: { nombre: nombre + '-otro', slug: nombre + '-otro' } });
    for (const bank of [
      { tenantId: otro.tenantId, moneda: 'USD', code: 'INACTIVE_ACCOUNT' },
      { tenantId, moneda: 'CUP', code: 'PAYMENT_ACCOUNT_CURRENCY_MISMATCH' },
    ]) {
      const cuenta = await prisma.cuentaBancaria.create({ data: { tenantId: bank.tenantId, nombreBanco: nombre,
        numeroCuenta: randomUUID(), moneda: bank.moneda, tipoCuenta: 'EFECTIVO', saldo: 1000 } });
      const input = { ...await request(), cuentaId: cuenta.cuentaId, formaPago: 'PAGO_COMPLETO' as const };
      expect(await restockProductoAction(input)).toMatchObject({ success: false, error: { code: bank.code } });
      expect(await saldo(cuenta.cuentaId)).toBe(1000);
      expect(await prisma.gastoCompra.count({ where: { tenantId, productoId: input.productoId } })).toBe(0);
    }
  });
});
