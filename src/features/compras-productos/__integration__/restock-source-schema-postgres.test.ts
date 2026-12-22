import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { prisma } from '@/lib/prisma';
import { assertDisposableDatabase, assertDisposableDatabaseIdentity } from '../../../../scripts/ci/disposable-database.mjs';

const url = assertDisposableDatabase(process.env);
const db = new Client({ connectionString: url });

describe('Procedencia RESTOCK: restricciones PostgreSQL', () => {
  let tenantId: string, productoId: string, otroProductoId: string, compraId: string, otraCompraId: string, terceraCompraId: string;
  let ventaItemId: string, facturaItemId: string, compraRegularId: string, inicializacionId: string;
  const loteId = randomUUID();
  const otroLoteId = randomUUID();

  beforeAll(async () => {
    await db.connect();
    const { rows: [identity] } = await db.query('SELECT current_database() AS "databaseName", current_user AS "roleName", inet_server_port() AS "serverPort"');
    assertDisposableDatabaseIdentity(identity, process.env);
    const nombre = 'restock-source-' + randomUUID();
    ({ tenantId } = await prisma.tenant.create({ data: { nombre, slug: nombre } }));
    const { catId: categoriaId } = await prisma.categoria.create({ data: { tenantId, nombre } });
    const { almacenId } = await prisma.almacen.create({ data: { tenantId, nombre } });
    const { vendorId: proveedorId } = await prisma.vendor.create({ data: { tenantId, nombre } });
    const { pvId: puntoDeVentaId } = await prisma.puntoDeVenta.create({ data: { tenantId, nombre } });
    const producto = () => prisma.producto.create({ data: { tenantId, categoriaId, almacenId, vendorId: proveedorId, nombre, stock: 10, precioCosto: 100, precioVenta: 200 } });
    ({ id: productoId } = await producto());
    ({ id: otroProductoId } = await producto());
    const compra = (productoId: string, tipoOperacion = 'RESTOCK') => prisma.compraProducto.create({ data: {
      tenantId, productoId, proveedorId, numeroFactura: '', facturaUrl: '', cantidad: 10,
      precioUnitario: 100, total: 1000, formaPago: 'PAGO_COMPLETO', estado: 'PAGADA', tipoOperacion,
    } });
    ({ compraProductoId: compraId } = await compra(productoId));
    ({ compraProductoId: otraCompraId } = await compra(productoId));
    ({ compraProductoId: terceraCompraId } = await compra(productoId));
    ({ compraProductoId: compraRegularId } = await compra(productoId, 'REGULAR'));
    ({ inicializacionId } = await prisma.inicializacionContable.create({ data: { tenantId, idempotencyKey: randomUUID(), payloadHash: 'f'.repeat(64) } }));
    const venta = await prisma.venta.create({ data: { tenantId, puntoDeVentaId, cantidad: 3, total: 600,
      items: { create: { productoId, cantidad: 3, precioUnitario: 200, total: 600 } },
    }, include: { items: true } });
    ventaItemId = venta.items[0].id;
    const factura = await prisma.compraDocumento.create({ data: { tenantId, proveedorId, formaPago: 'PARCIAL', estado: 'RECIBIDA',
      items: { create: { tenantId, productoId, cantidad: 3, precioUnitario: 100, totalLinea: 300 } },
    }, include: { items: true } });
    facturaItemId = factura.items[0].compraDocumentoItemId;
    await db.query('BEGIN');
  });

  // Los fixtures son sintéticos; las pruebas SQL se revierten juntas y la BD es desechable.
  afterAll(async () => {
    await db.query('ROLLBACK');
    await db.end();
    await prisma.$disconnect();
  });

  function lote(id: string, restockId: string | null, moneda: string | null, costo: number | null, producto = productoId) {
    return db.query(`INSERT INTO "Lote" (id,"tenantId","productoId",codigo,"cantidadInicial","cantidadDisponible","restockId","monedaRestock","costoRestock","updatedAt")
      VALUES ($1,$2,$3,$1,10,10,$4,$5,$6,now())`, [id,tenantId,producto,restockId,moneda,costo]);
  }
  function asignacion(restockId: string | null, lote: string | null, directo: string | null = null, costo: number | null = 100) {
    return db.query(`INSERT INTO purchase_allocations (id,"tenantId","ventaItemId","restockId","loteId","compraDocumentoItemId",cantidad,
      "costoUnitarioSnapshot","fifoMonedaOrigen","fifoFechaFuente","updatedAt")
      VALUES ($1,$2,$3,$4,$5,$6,1,$7,'CUP',now(),now())`, [randomUUID(),tenantId,ventaItemId,restockId,lote,directo,costo]);
  }
  async function rechaza(callback: () => Promise<unknown>, code: string) {
    await db.query('SAVEPOINT prueba');
    try { await expect(callback()).rejects.toMatchObject({ code }); }
    finally {
      await db.query('ROLLBACK TO SAVEPOINT prueba');
      await db.query('RELEASE SAVEPOINT prueba');
    }
  }

  it('expone contrato de procedencia RESTOCK en lote y asignación', async () => {
    const { rows } = await db.query(`SELECT table_name, column_name FROM information_schema.columns
      WHERE table_schema = 'public' AND ((table_name = 'Lote' AND column_name IN ('restockId','monedaRestock','costoRestock'))
        OR (table_name = 'purchase_allocations' AND column_name = 'restockId'))`);
    expect(rows.map(r => r.table_name + '.' + r.column_name).sort()).toEqual([
      'Lote.costoRestock','Lote.monedaRestock','Lote.restockId','purchase_allocations.restockId',
    ]);
  });

  it('acepta un lote por compra y una asignación con su fuente; conserva compra directa anterior', async () => {
    await lote(loteId, compraId, 'CUP', 100);
    await lote(otroLoteId, otraCompraId, 'CUP', 100);
    await asignacion(compraId, loteId);
    await asignacion(null, null, facturaItemId);
    expect((await db.query('SELECT count(*)::int AS n FROM purchase_allocations WHERE "ventaItemId" = $1', [ventaItemId])).rows[0].n).toBe(2);
  });

  it('rechaza duplicar compra, ligar producto ajeno o persistir datos parciales de lote', async () => {
    await rechaza(() => lote(randomUUID(), compraId, 'CUP', 100), '23505');
    await rechaza(() => lote(randomUUID(), terceraCompraId, 'CUP', 100, otroProductoId), '23503');
    await rechaza(() => lote(randomUUID(), null, 'CUP', 100), '23514');
    await rechaza(() => lote(randomUUID(), compraId, null, 100), '23514');
  });

  it('rechaza asignación sin evidencia, con fuente doble o lote RESTOCK de otra compra', async () => {
    await rechaza(() => asignacion(compraId, loteId, null, null), '23514');
    await rechaza(() => asignacion(compraId, loteId, facturaItemId), '23514');
    await rechaza(() => asignacion(compraId, otroLoteId), '23503');
    await rechaza(() => asignacion(null, loteId, facturaItemId), '23514');
    await rechaza(() => asignacion(null, null), '23514');
  });

  it('impide convertir una compra regular en fuente de lote RESTOCK o reclasificar una compra vinculada', async () => {
    await rechaza(() => lote(randomUUID(), compraRegularId, 'CUP', 100), '23514');
    await rechaza(() => db.query('UPDATE "CompraProducto" SET "tipoOperacion" = $1 WHERE "compraProductoId" = $2', ['REGULAR', compraId]), '23514');
  });

  it('impide atribuir un lote RESTOCK a la apertura o modificar su evidencia', async () => {
    await rechaza(() => db.query(`INSERT INTO inventario_inicial_fuentes (id,"tenantId","inicializacionId","loteId","productoId",cantidad,
      "costoUnitario",moneda,"fechaCorte","montoFuncional","monedaFuncional",evidencia,"evidenciaHash")
      VALUES ($1,$2,$3,$4,$5,10,100,'CUP',now(),1000,'CUP','{}',$6)`,
      [randomUUID(),tenantId,inicializacionId,loteId,productoId,'e'.repeat(64)]), '23514');
    await rechaza(() => db.query('UPDATE "Lote" SET "costoRestock" = 200 WHERE id = $1', [loteId]), '23514');
  });


  it('protege evidencia de reversión nueva sin atribuir retrospectivamente fuentes anteriores', async () => {
    expect((await db.query('SELECT "restockReversalSnapshot" AS snapshot FROM "Lote" WHERE id = $1', [loteId])).rows[0].snapshot).toBeNull();
    await rechaza(() => db.query('UPDATE "Lote" SET "restockReversalSnapshot" = $1 WHERE id = $2',
      [{ version: 1 }, loteId]), '23514');
    const id = randomUUID();
    await rechaza(() => db.query(`INSERT INTO "Lote" (id,"tenantId","productoId",codigo,"cantidadInicial","cantidadDisponible",
      "restockReversalSnapshot","updatedAt") VALUES ($1,$2,$3,$1,10,10,$4,now())`,
      [id, tenantId, productoId, { version: 1 }]), '23514');
    await db.query(`INSERT INTO "Lote" (id,"tenantId","productoId",codigo,"cantidadInicial","cantidadDisponible",
      "restockId","monedaRestock","costoRestock","restockReversalSnapshot","updatedAt") VALUES ($1,$2,$3,$1,10,10,$4,'CUP',100,$5,now())`,
      [id, tenantId, productoId, terceraCompraId, { version: 1, sourceProductId: productoId }]);
    await rechaza(() => db.query('UPDATE "Lote" SET "restockReversalSnapshot" = NULL WHERE id = $1', [id]), '23514');
    await rechaza(() => db.query('UPDATE "Lote" SET "restockReversalSnapshot" = $1 WHERE id = $2',
      [{ version: 1, sourceProductId: otroProductoId }, id]), '23514');
    expect((await db.query('SELECT "restockReversalSnapshot" AS snapshot FROM "Lote" WHERE id = $1', [id])).rows[0].snapshot)
      .toEqual({ version: 1, sourceProductId: productoId });
  });

  it('rechaza anular o borrar lógicamente RESTOCK con fuente consumida o sin consumir', async () => {
    for (const id of [compraId, otraCompraId, terceraCompraId]) {
      await rechaza(() => db.query('UPDATE "CompraProducto" SET estado = $1 WHERE "compraProductoId" = $2', ['ANULADA', id]), '23514');
      await rechaza(() => db.query('UPDATE "CompraProducto" SET "deletedAt" = now() WHERE "compraProductoId" = $1', [id]), '23514');
    }
    await db.query('UPDATE "CompraProducto" SET estado = $1 WHERE "compraProductoId" = $2', ['PENDIENTE', compraId]);
    expect((await db.query('SELECT estado FROM "CompraProducto" WHERE "compraProductoId" = $1', [compraId])).rows[0].estado).toBe('PENDIENTE');
  });

});
