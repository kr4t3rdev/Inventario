import { deepEqual, equal, ok, throws } from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  assertDisposableDatabase,
  assertDisposableDatabaseIdentity,
} from '../../ci/disposable-database.mjs';

const url = new URL(assertDisposableDatabase(process.env));
const audit = fileURLToPath(new URL('../inventory-reconciliation.sql', import.meta.url));
const suffix = randomUUID();
const tenant = 'a-' + suffix;
const other = 'b-' + suffix;
const psql = (args, input) => execFileSync('psql', ['-XAtq', '-v', 'ON_ERROR_STOP=1', ...args], {
  input, encoding: 'utf8',
  env: {
    PATH: process.env.PATH, PGHOST: url.hostname, PGPORT: url.port,
    PGUSER: decodeURIComponent(url.username), PGDATABASE: decodeURIComponent(url.pathname.slice(1)),
    ...(url.password ? { PGPASSWORD: decodeURIComponent(url.password) } : {}),
  },
}).trim();

function report(id = tenant) {
  return JSON.parse(psql(['-v', 'tenant_id=' + id, '-f', audit]));
}

before(() => {
  const identity = JSON.parse(psql(['-c', `SELECT json_build_object(
    'databaseName', current_database(), 'roleName', current_user,
    'serverPort', inet_server_port())`]));
  assertDisposableDatabaseIdentity(identity, process.env);
  psql(['-v', 'a=' + tenant, '-v', 'b=' + other], `
    BEGIN;
    SET LOCAL TIME ZONE 'UTC';
    INSERT INTO tenants ("tenantId", nombre, "updatedAt") VALUES
      (:'a', 'Tenant A', now()), (:'b', 'Tenant B', now());
    INSERT INTO "Categoria" ("catId", "tenantId", nombre, "updatedAt")
      SELECT t || '-cat', t, 'Categoría', now() FROM (VALUES (:'a'), (:'b')) AS x(t);
    INSERT INTO "Almacen" ("almacenId", "tenantId", nombre, "updatedAt")
      SELECT t || '-wh', t, 'Almacén', now() FROM (VALUES (:'a'), (:'b')) AS x(t);
    INSERT INTO "Vendor" ("vendorId", "tenantId", nombre, "updatedAt")
      VALUES (:'a' || '-vendor', :'a', 'Proveedor', now());
    INSERT INTO "Producto" (id, "tenantId", nombre, "precioCosto", "precioVenta", stock,
      "categoriaId", "almacenId", "updatedAt", "productoPadreId", "esVariante")
    SELECT :'a' || '-' || n, :'a', n, 100, 150, qty, :'a' || '-cat', :'a' || '-wh', now(),
      NULL, false FROM (VALUES ('ok', 12), ('pos-only', 4), ('broken', 8), ('orphan', 0), ('vale-product', 0)) x(n, qty);
    INSERT INTO "Producto" (id, "tenantId", nombre, "precioCosto", "precioVenta", stock,
      "categoriaId", "almacenId", "updatedAt", "productoPadreId", "esVariante")
    VALUES (:'b' || '-secret', :'b', 'Ajeno', 100, 150, 90, :'b' || '-cat',
      :'b' || '-wh', now(), NULL, false),
      (:'a' || '-child', :'a', 'Hijo', 100, 150, 0, :'a' || '-cat',
      :'a' || '-wh', now(), :'a' || '-ok', false);
    INSERT INTO producto_plantillas (id, "tenantId", nombre, atributos, "updatedAt")
    VALUES (:'a' || '-template', :'a', 'Plantilla', '{}', now());
    INSERT INTO "Producto" (id, "tenantId", nombre, "precioCosto", "precioVenta", stock,
      "categoriaId", "almacenId", "updatedAt", "productoPadreId", "esVariante",
      "plantillaId", "atributoJson", sku)
    VALUES (:'a' || '-variant', :'a', 'Variante', 100, 150, 0, :'a' || '-cat',
      :'a' || '-wh', now(), :'a' || '-ok', true, :'a' || '-template', '{}', 'variant');
    INSERT INTO "StockUbicacion" (id, "tenantId", "productoId", "tipoUbicacion",
      "ubicacionId", cantidad, "cantidadReservada", "cantidadDisponible", "updatedAt")
    VALUES (:'a' || '-s1', :'a', :'a' || '-ok', 'almacen', :'a' || '-wh', 10, 2, 8, now()),
      (:'a' || '-s2', :'a', :'a' || '-ok', 'punto_venta', :'a' || '-pos', 2, 0, 2, now()),
      (:'a' || '-s-pos', :'a', :'a' || '-pos-only', 'punto_venta', :'a' || '-pos', 4, 0, 4, now()),
      (:'a' || '-s3', :'a', :'a' || '-broken', 'almacen', :'a' || '-wh', 6, 2, 5, now()),
      (:'b' || '-s1', :'b', :'b' || '-secret', 'almacen', :'b' || '-wh', 90, 0, 90, now());
    INSERT INTO "Ubicacion" (id, "tenantId", "almacenId", nombre, tipo, "updatedAt")
    VALUES (:'a' || '-leaf', :'a', :'a' || '-wh', 'General', 'HOJA', now());
    INSERT INTO "StockUbicacionDetalle" (id, "tenantId", "productoId", "almacenId",
      "ubicacionHijaId", cantidad, "cantidadReservada", "cantidadDisponible", "updatedAt")
    VALUES (:'a' || '-d1', :'a', :'a' || '-ok', :'a' || '-wh', :'a' || '-leaf', 10, 2, 8, now()),
      (:'a' || '-d2', :'a', :'a' || '-broken', :'a' || '-wh', :'a' || '-leaf', 7, 2, 5, now());
    INSERT INTO "StockMoveLine" (id, "tenantId", "productoTenantId", "productoId",
      "tipoOrigen", "origenId", "tipoUbicacion", "ubicacionId", cantidad,
      "costoUnitario", "costoTotal", "createdAt")
    SELECT :'a' || '-' || n, :'a', :'a', :'a' || '-' || p, kind::"TipoOrigenMovimiento",
      :'a' || '-' || origin, location, :'a' || '-' || loc, qty, 100, qty * 100,
      CASE WHEN n = 'm6' THEN now() + interval '1 day' ELSE now() END
    FROM (VALUES
      ('m1', 'ok', 'INVENTARIO_INICIAL', 'opening', 'almacen', 'wh', 12),
      ('m2', 'ok', 'TRANSFERENCIA', 'transfer', 'almacen', 'wh', -2),
      ('m3', 'ok', 'TRANSFERENCIA', 'transfer', 'punto_venta', 'pos', 2),
      ('m4', 'broken', 'COMPRA', 'purchase', 'almacen', 'wh', 9),
      ('m5', 'orphan', 'VENTA', 'sale', 'almacen', 'wh', -3),
      ('m6', 'ok', 'COMPRA', 'future', 'almacen', 'wh', 5)
    ) x(n, p, kind, origin, location, loc, qty);
    INSERT INTO "CompraProducto" ("compraProductoId", "tenantId", "productoId", "numeroFactura",
      "facturaUrl", cantidad, "precioUnitario", total, "updatedAt", "proveedorId", "formaPago",
      estado, "tipoOperacion")
    SELECT :'a' || '-' || n, :'a', :'a' || '-' || p, '', '', 1, 100, 100, now(),
      :'a' || '-vendor', 'PAGO_COMPLETO', state, 'RESTOCK'
    FROM (VALUES ('buy', 'child', 'PAGADA'), ('void', 'child', 'ANULADA'),
      ('variant-buy', 'variant', 'PAGADA')) x(n,p,state);
    INSERT INTO "Vendor" ("vendorId","tenantId",nombre,"updatedAt")
    VALUES (:'b' || '-vendor',:'b','Proveedor ajeno',now());
    INSERT INTO "Producto" (id,"tenantId",nombre,"precioCosto","precioVenta",stock,"categoriaId","almacenId","updatedAt")
    SELECT :'a' || '-' || n,:'a','Mismo nombre',999,150,10,:'a' || '-cat',:'a' || '-wh',now()
    FROM (VALUES ('restock-root'),('restock-ambiguous')) v(n);
    INSERT INTO "GastoCompra" ("gastoCompraId","tenantId","productoId","vendorId",cantidad,"precioUnitario",total,"updatedAt")
    SELECT :'a' || '-' || n || '-gasto',:'a',:'a' || '-restock-root',:'a' || '-vendor',3,80,240,now()
    FROM (VALUES ('legacy-direct'),('mapped'),('bad-lot')) v(n);
    INSERT INTO "GastoCompra" ("gastoCompraId","tenantId","productoId","vendorId",cantidad,"precioUnitario",total,"updatedAt")
    VALUES (:'b' || '-gasto',:'b',:'b' || '-secret',:'b' || '-vendor',3,80,240,now());
    INSERT INTO "CompraProducto" ("compraProductoId","tenantId","productoId","numeroFactura","facturaUrl",
      cantidad,"precioUnitario",total,"updatedAt","proveedorId","formaPago",estado,"tipoOperacion","gastoCompraId")
    SELECT :'a' || '-' || n,:'a',CASE WHEN n='foreign-product' THEN :'b' || '-secret' ELSE :'a' || '-restock-root' END,
      '', '',3,80,240,now(),:'a' || '-vendor','PAGO_COMPLETO','PAGADA','RESTOCK',
      CASE WHEN n='foreign-expense' THEN :'b' || '-gasto'
        WHEN n='foreign-product' THEN NULL ELSE :'a' || '-' || n || '-gasto' END
    FROM (VALUES ('legacy-direct'),('mapped'),('bad-lot'),('foreign-expense'),('foreign-product')) v(n);
    INSERT INTO "CompraProducto" ("compraProductoId","tenantId","productoId","numeroFactura","facturaUrl",
      cantidad,"precioUnitario",total,"updatedAt","proveedorId","formaPago",estado,"tipoOperacion")
    VALUES (:'b' || '-restock-secret',:'b',:'b' || '-secret','','',3,80,240,now(),:'b' || '-vendor','PAGO_COMPLETO','PAGADA','RESTOCK');
    INSERT INTO "Lote" (id,"tenantId","productoId",codigo,"cantidadInicial","cantidadDisponible","restockId","monedaRestock","costoRestock","updatedAt")
    SELECT :'a' || '-' || n || '-lot',:'a',:'a' || '-restock-root','RESTOCK-' || n,qty,qty,:'a' || '-' || n,'CUP',cost,now()
    FROM (VALUES ('mapped',3,80),('bad-lot',2,90)) v(n,qty,cost);
    INSERT INTO "StockMoveLine" (id,"tenantId","productoTenantId","productoId","tipoOrigen","origenId",
      "tipoUbicacion","ubicacionId",cantidad,"costoUnitario","costoTotal")
    SELECT :'a' || '-' || n || '-move',:'a',:'a',:'a' || '-restock-root','COMPRA',:'a' || '-' || n || '-gasto',
      'almacen',:'a' || '-wh',3,80,240 FROM (VALUES ('legacy-direct'),('mapped')) v(n);
    INSERT INTO "ValeSalida" ("valeSalidaId", "tenantId", concepto, estado, "updatedAt")
    SELECT :'a' || '-' || n, :'a', n, state, now()
    FROM (VALUES ('vale-ok','COMPLETADA'), ('vale-legacy','COMPLETADA'), ('vale-partial','COMPLETADA'),
      ('vale-reversed','anulada'), ('vale-bad-rev','anulada'), ('vale-foreign','COMPLETADA'),
      ('vale-empty','COMPLETADA'), ('vale-extra','COMPLETADA')) v(n,state);
    INSERT INTO "ValeSalida" ("valeSalidaId", "tenantId", concepto, estado, "updatedAt")
    VALUES (:'b' || '-vale-secret', :'b', 'Otro tenant', 'COMPLETADA', now());
    INSERT INTO "ValeSalidaItem" ("valeSalidaItemId","tenantId","valeSalidaId","productoId",cantidad,
      "sourceTipoUbicacion","sourceUbicacionId")
    SELECT :'a' || '-' || n || '-item', CASE WHEN n = 'vale-foreign' THEN :'b' ELSE :'a' END,
      :'a' || '-' || n, :'a' || '-vale-product', 3, 'almacen', :'a' || '-wh'
    FROM (VALUES ('vale-ok'), ('vale-legacy'), ('vale-partial'), ('vale-reversed'),
      ('vale-bad-rev'), ('vale-foreign'), ('vale-extra')) v(n);
    INSERT INTO "StockMoveLine" (id,"tenantId","productoTenantId","productoId","tipoOrigen",
      "origenId","tipoUbicacion","ubicacionId","ubicacionHijaId",cantidad,"costoUnitario","costoTotal",secuencia)
    SELECT :'a' || '-' || n || '-' || seq || CASE WHEN reverse THEN '-rev' ELSE '-out' END, :'a', :'a', :'a' || '-vale-product', 'PRODUCCION',
      :'a' || '-' || n, 'almacen', :'a' || '-wh', :'a' || '-leaf', qty, cost, qty * cost,
      CASE WHEN reverse THEN 'REV-' ELSE '' END || 'VALE-' || :'a' || '-' || n || '-item-' || seq
    FROM (VALUES ('vale-ok','0',-2,70,false), ('vale-ok','1',-1,70,false),
      ('vale-partial','0',-2,70,false), ('vale-reversed','0',-3,70,false),
      ('vale-reversed','0',3,70,true), ('vale-bad-rev','0',-3,70,false),
      ('vale-bad-rev','0',3,99,true), ('vale-extra','0',-3,70,false),
      ('vale-extra','9',1,70,true)) v(n,seq,qty,cost,reverse);
    INSERT INTO "StockMoveLine" (id,"tenantId","productoTenantId","productoId","tipoOrigen",
      "origenId","tipoUbicacion","ubicacionId","ubicacionHijaId",cantidad,"costoUnitario","costoTotal",secuencia)
    VALUES (:'a' || '-orphan-vale-move', :'a', :'a', :'a' || '-vale-product', 'PRODUCCION',
      :'a' || '-vale-missing', 'almacen', :'a' || '-wh', :'a' || '-leaf', -1, 70, -70, 'VALE-removed-item-0');
    INSERT INTO "Almacen" ("almacenId", "tenantId", nombre, "updatedAt")
    VALUES (:'a' || '-dest', :'a', 'Destino', now());
    INSERT INTO "Ubicacion" (id,"tenantId","almacenId",nombre,tipo,"updatedAt")
    VALUES (:'a' || '-dest-leaf', :'a', :'a' || '-dest', 'General','HOJA',now());
    INSERT INTO "Transferencia" ("transferenciaId","tenantId","productoId",cantidad,"cantidadRecibida",
      estado,"origenId","destinoId","updatedAt")
    SELECT :'a' || '-' || n, :'a', :'a' || '-vale-product', 5, recibida, estado,
      :'a' || '-wh', CASE WHEN n = 'tr-foreign' THEN :'b' || '-wh' ELSE :'a' || '-dest' END, now()
    FROM (VALUES ('tr-ok','COMPLETADA',NULL::int), ('tr-legacy','COMPLETADA',NULL),
      ('tr-partial','PARCIAL',2), ('tr-cancel','CANCELADA',NULL),
      ('tr-bad-rev','CANCELADA',NULL), ('tr-foreign','COMPLETADA',NULL),
      ('tr-missing','COMPLETADA',NULL), ('tr-pending','PENDIENTE',NULL)) t(n,estado,recibida);
    INSERT INTO "Transferencia" ("transferenciaId","tenantId","productoId",cantidad,estado,
      "origenId","destinoId","updatedAt")
    VALUES (:'b' || '-tr-secret', :'b', :'b' || '-secret', 1, 'PENDIENTE', :'b' || '-wh', :'b' || '-wh', now());
    INSERT INTO "StockMoveLine" (id,"tenantId","productoTenantId","productoId","tipoOrigen",
      "origenId","tipoUbicacion","ubicacionId","ubicacionHijaId",cantidad,"costoUnitario","costoTotal",secuencia)
    SELECT :'a' || '-' || n || '-' || seq, :'a', :'a', :'a' || '-vale-product', 'TRANSFERENCIA',
      :'a' || '-' || n, 'almacen', :'a' || '-' || loc, :'a' || '-' || leaf, qty, cost, qty*cost, seq
    FROM (VALUES ('tr-ok','SALIDA-0-HOJA-0','wh','leaf',-5,100), ('tr-ok','ENTRADA-0-HOJA-0','dest','dest-leaf',5,100),
      ('tr-legacy','SALIDA-0','wh','leaf',-5,100), ('tr-legacy','ENTRADA-0','dest','dest-leaf',5,100),
      ('tr-partial','SALIDA-0-HOJA-0','wh','leaf',-2,100), ('tr-partial','ENTRADA-0-HOJA-0','dest','dest-leaf',2,100),
      ('tr-cancel','SALIDA-0-HOJA-0','wh','leaf',-5,100), ('tr-cancel','ENTRADA-0-HOJA-0','dest','dest-leaf',5,100),
      ('tr-cancel','REV-SALIDA-0-HOJA-0','wh','leaf',5,100), ('tr-cancel','REV-ENTRADA-0-HOJA-0','dest','dest-leaf',-5,100),
      ('tr-bad-rev','SALIDA-0-HOJA-0','wh','leaf',-5,100), ('tr-bad-rev','ENTRADA-0-HOJA-0','dest','dest-leaf',5,100),
      ('tr-bad-rev','REV-SALIDA-0-HOJA-0','wh','leaf',5,99), ('tr-bad-rev','REV-ENTRADA-0-HOJA-0','dest','dest-leaf',-5,100)
    ) v(n,seq,loc,leaf,qty,cost);
    INSERT INTO "Merma" ("mermaId","tenantId","productoId","almacenId",cantidad,"costoTotal","updatedAt")
    SELECT :'a' || '-' || n, :'a', :'a' || '-vale-product',
      CASE WHEN n = 'merma-foreign' THEN :'b' || '-wh' ELSE :'a' || '-wh' END,
      3, CASE WHEN n = 'merma-ok' THEN 300.375 ELSE 300 END, now() FROM (VALUES ('merma-ok'),('merma-legacy'),('merma-missing'),('merma-foreign')) v(n);
    INSERT INTO "Merma" ("mermaId","tenantId","productoId","almacenId",cantidad,"updatedAt")
    VALUES (:'b' || '-merma-secret', :'b', :'b' || '-secret', :'b' || '-wh', 1, now());
    INSERT INTO "AjusteInventario" (id,"tenantId","productoId","tipoUbicacion","ubicacionId", motivo,
      "cantidadTeorica","cantidadContada",diferencia,"costoUnitario","costoTotal",estado,"origenMermaId")
    SELECT :'a' || '-' || n || '-mirror', :'a', :'a' || '-vale-product', 'almacen', :'a' || '-wh',
      'PERDIDA', 10, 7, -3, CASE WHEN n = 'merma-ok' THEN 100.125 ELSE 100 END,
      CASE WHEN n = 'merma-ok' THEN -300.375 ELSE -300 END, estado, :'a' || '-' || n
    FROM (VALUES ('merma-ok','APLICADO'),('merma-legacy','APLICADO'),
      ('merma-reversed','ANULADO'),('merma-bad-rev','ANULADO')) v(n,estado);
    INSERT INTO "StockMoveLine" (id,"tenantId","productoTenantId","productoId","tipoOrigen",
      "origenId","tipoUbicacion","ubicacionId","ubicacionHijaId",cantidad,"costoUnitario","costoTotal",secuencia)
    SELECT :'a' || '-' || n || '-' || seq, :'a', :'a', :'a' || '-vale-product', 'MERMA',
      :'a' || '-' || n, 'almacen', :'a' || '-wh', :'a' || '-leaf', qty, cost, qty*cost, seq
    FROM (VALUES ('merma-ok','SALIDA-0-HOJA-0',-3,100.125), ('merma-legacy','SALIDA-0',-3,100),
      ('merma-reversed','SALIDA-0-HOJA-0',-3,100),('merma-reversed','REV-SALIDA-0-HOJA-0',3,100),
      ('merma-bad-rev','SALIDA-0-HOJA-0',-3,100),('merma-bad-rev','REV-SALIDA-0-HOJA-0',3,99),
      ('merma-orphan','SALIDA-0-HOJA-0',-3,100)) v(n,seq,qty,cost);
    INSERT INTO "AjusteInventario" (id,"tenantId","productoId","tipoUbicacion","ubicacionId",motivo,
      "cantidadTeorica","cantidadContada",diferencia,"costoUnitario","costoTotal",estado)
    SELECT :'a' || '-' || n, :'a', :'a' || '-vale-product', 'almacen', :'a' || '-wh',
      'ERROR_CONTEO',10,7,-3,100,-300,estado
    FROM (VALUES ('adj-ok','APLICADO'),('adj-legacy','APLICADO'),('adj-missing','APLICADO'),
      ('adj-reversed','ANULADO'),('adj-bad-rev','ANULADO'),('adj-unexpected','APLICADO')) v(n,estado);
    INSERT INTO "StockMoveLine" (id,"tenantId","productoTenantId","productoId","tipoOrigen",
      "origenId","tipoUbicacion","ubicacionId","ubicacionHijaId",cantidad,"costoUnitario","costoTotal",secuencia)
    SELECT :'a' || '-' || n || '-' || seq, :'a', :'a', :'a' || '-vale-product','AJUSTE',
      :'a' || '-' || n,'almacen',:'a' || '-wh',:'a' || '-leaf',qty,cost,qty*cost,seq
    FROM (VALUES ('adj-ok','AJUSTE-0-HOJA-0',-2,100),('adj-ok','AJUSTE-0-HOJA-1',-1,100),
      ('adj-legacy','AJUSTE-0',-3,100),
      ('adj-reversed','AJUSTE-0-HOJA-0',-3,100),('adj-reversed','REV-AJUSTE-0-HOJA-0',3,100),
      ('adj-bad-rev','AJUSTE-0-HOJA-0',-3,100),('adj-bad-rev','REV-AJUSTE-0-HOJA-0',3,99),
      ('adj-unexpected','AJUSTE-0-HOJA-0',-3,100),('adj-unexpected','REV-AJUSTE-0-HOJA-0',3,100),
      ('adj-orphan','AJUSTE-0-HOJA-0',-3,100)) v(n,seq,qty,cost);
    INSERT INTO "User" (id,"userId",name,email,password,"updatedAt")
    SELECT :'a' || '-' || n || '-id', :'a' || '-' || n,n,:'a' || '-' || n || '@test.local','fixture',now()
    FROM (VALUES ('u1'),('u2')) v(n);
    INSERT INTO "ConteoInventario" (id,"tenantId","tipoUbicacion","ubicacionId",estado,"updatedAt")
    SELECT :'a' || '-' || n, :'a','almacen',:'a' || '-wh',estado,now()
    FROM (VALUES ('count-ok','AJUSTADO'),('count-legacy','AJUSTADO'),('count-missing','AJUSTADO'),
      ('count-foreign','CONTEO_1'),('count-capture','CONTEO_2'),('count-cancel','CANCELADO'),
      ('count-extra','AJUSTADO')) v(n,estado);
    INSERT INTO "ConteoInventario" (id,"tenantId","tipoUbicacion","ubicacionId",estado,"updatedAt")
    VALUES (:'b' || '-count-secret',:'b','almacen',:'b' || '-wh','BORRADOR',now());
    INSERT INTO "AjusteInventario" (id,"tenantId","productoId","tipoUbicacion","ubicacionId",motivo,
      "cantidadTeorica","cantidadContada",diferencia,"costoUnitario","costoTotal",estado,"origenConteoId")
    SELECT :'a' || '-' || n || '-adj', :'a', :'a' || '-vale-product','almacen',:'a' || '-wh',
      'ERROR_CONTEO',10,7,-3,100,-300,'APLICADO',:'a' || '-' || n
    FROM (VALUES ('count-ok'),('count-legacy'),('count-missing'),('count-extra')) v(n);
    INSERT INTO "ConteoLinea" (id,"conteoId","tenantId","productoId",teorico,conteo1,conteo2,"contadoFinal",
      "usuario1Id","usuario2Id","ajusteId","updatedAt")
    SELECT :'a' || '-' || n || '-line',:'a' || '-' || n, CASE WHEN n='count-foreign' THEN :'b' ELSE :'a' END,
      :'a' || '-vale-product',10,7,CASE WHEN n='count-capture' THEN NULL ELSE 7 END,
      CASE WHEN n IN ('count-foreign','count-capture','count-cancel') THEN NULL ELSE 7 END,
      :'a' || '-u1', CASE WHEN n='count-capture' THEN :'a' || '-u1' ELSE :'a' || '-u2' END,
      CASE WHEN n IN ('count-foreign','count-capture','count-cancel') THEN NULL ELSE :'a' || '-' || n || '-adj' END, now()
    FROM (VALUES ('count-ok'),('count-legacy'),('count-missing'),('count-foreign'),('count-capture'),
      ('count-cancel'),('count-extra')) v(n);
    INSERT INTO "StockMoveLine" (id,"tenantId","productoTenantId","productoId","tipoOrigen",
      "origenId","tipoUbicacion","ubicacionId","ubicacionHijaId",cantidad,"costoUnitario","costoTotal",secuencia)
    SELECT :'a' || '-' || n || '-' || seq, :'a', :'a', :'a' || '-vale-product','CONTEO',
      :'a' || '-' || n,'almacen',:'a' || '-wh',:'a' || '-leaf',qty,100,qty*100,
      'CONTEO-' || :'a' || '-' || n || '-line' || seq
    FROM (VALUES ('count-ok','-HOJA-0',-2),('count-ok','-HOJA-1',-1),('count-legacy','',-3),
      ('count-extra','-HOJA-0',-3),('count-extra','-otro',1),('count-orphan','-HOJA-0',-3)) v(n,seq,qty);
    INSERT INTO "ConteoInventario" (id,"tenantId","tipoUbicacion","ubicacionId",estado,"updatedAt")
    SELECT :'a' || '-' || n, :'a','almacen',:'a' || '-wh','AJUSTADO',now()
    FROM (VALUES ('count-zero'),('count-mirror'),('count-same-author')) v(n);
    INSERT INTO "AjusteInventario" (id,"tenantId","productoId","tipoUbicacion","ubicacionId",motivo,
      "cantidadTeorica","cantidadContada",diferencia,"costoUnitario","costoTotal",estado,"origenConteoId")
    VALUES (:'a' || '-count-mirror-adj',:'a',:'a' || '-vale-product','almacen',:'a' || '-wh',
      'ERROR_CONTEO',10,8,-2,100,-200,'APLICADO',:'a' || '-count-mirror');
    INSERT INTO "ConteoLinea" (id,"conteoId","tenantId","productoId",teorico,conteo1,conteo2,"contadoFinal",
      "usuario1Id","usuario2Id","ajusteId","updatedAt")
    SELECT :'a' || '-' || n || '-line',:'a' || '-' || n,:'a',:'a' || '-vale-product',10,fin,fin,fin,
      :'a' || '-u1',CASE WHEN n='count-same-author' THEN :'a' || '-u1' ELSE :'a' || '-u2' END,
      CASE WHEN n='count-mirror' THEN :'a' || '-count-mirror-adj' ELSE NULL END, now()
    FROM (VALUES ('count-zero',10),('count-mirror',7),('count-same-author',10)) v(n,fin);
    INSERT INTO "StockMoveLine" (id,"tenantId","productoTenantId","productoId","tipoOrigen",
      "origenId","tipoUbicacion","ubicacionId","ubicacionHijaId",cantidad,"costoUnitario","costoTotal",secuencia)
    VALUES (:'a' || '-count-mirror-move',:'a',:'a',:'a' || '-vale-product','CONTEO',
      :'a' || '-count-mirror','almacen',:'a' || '-wh',:'a' || '-leaf',-3,100,-300,
      'CONTEO-' || :'a' || '-count-mirror-line-HOJA-0');
    COMMIT;
  `);
});

test('mantiene físico y disponible separados, no suma el detalle ni pierde signos', () => {
  const result = report();
  equal(result.soloLectura, true);
  const rows = result.ubicaciones.filter(x => x.producto_id === tenant + '-ok');
  equal(rows.length, 2);
  const [wh, pos] = rows;
  deepEqual([wh.fisico, wh.reservado, wh.disponible, wh.detalle_fisico, wh.kardex_observado],
    [10, 2, 8, 10, 10]);
  deepEqual(wh.alertas, []);
  deepEqual([pos.fisico, pos.kardex_observado, pos.apertura_observada], [2, 2, false]);
});

test('la proyección legacy es global y no inventa saldo faltante en el almacén por defecto', () => {
  const rows = report().ubicaciones.filter(x => x.producto_id === tenant + '-pos-only');
  equal(rows.length, 1);
  equal(rows[0].tipo_ubicacion, 'punto_venta');
  equal(rows[0].stock_legado_total, 4);
  equal(rows[0].stock_fisico_total, 4);
  deepEqual(rows[0].alertas, []);
});

test('reporta divergencias sin tratar un Kardex incompleto como saldo certificado', () => {
  const broken = report().ubicaciones.find(x => x.producto_id === tenant + '-broken');
  deepEqual(broken.alertas,
    ['DISPONIBLE_INCONSISTENTE', 'DETALLE_EXCEDE_AGREGADO', 'PROYECCION_LEGADA_DISTINTA',
      'KARDEX_OBSERVADO_DISTINTO']);
  equal(broken.apertura_observada, false);
  equal(broken.delta_kardex, -3);
  const orphan = report().ubicaciones.find(x => x.producto_id === tenant + '-orphan');
  equal(orphan.fisico, null);
  equal(orphan.kardex_observado, -3);
  ok(orphan.alertas.includes('SALDO_NO_REGISTRADO'));
});

test('aísla la empresa y solo muestra candidatos históricos, sin aplicar un mapeo', () => {
  const result = report();
  equal(result.empresaEncontrada, true);
  ok(!JSON.stringify(result).includes(other));
  deepEqual(result.candidatos, [
    { producto_id: tenant + '-child', padre_id: tenant + '-ok', compras_activas: 1 },
  ]);
  const missing = report('inexistente-' + suffix);
  deepEqual([missing.empresaEncontrada, missing.ubicaciones, missing.candidatos], [false, [], []]);
});

test('clasifica vales históricos sin inventar salidas ni considerar neto cero como prueba', () => {
  const result = report();
  equal(result.totalVales, 8);
  equal(result.valesConAlertas, 6);
  const vale = name => result.vales.find(v => v.vale_id === tenant + '-' + name);
  deepEqual(vale('vale-ok').alertas, []);
  deepEqual(vale('vale-reversed').alertas, []);
  ok(vale('vale-legacy').alertas.includes('SALIDA_SIN_EVIDENCIA'));
  ok(vale('vale-partial').alertas.includes('SALIDA_CANTIDAD_DISTINTA'));
  ok(vale('vale-bad-rev').alertas.includes('REVERSO_NO_COINCIDE'));
  ok(vale('vale-foreign').alertas.includes('RELACION_INVALIDA'));
  ok(vale('vale-empty').alertas.includes('VALE_SIN_LINEAS'));
  ok(vale('vale-extra').alertas.includes('REVERSO_INESPERADO'));
  ok(!JSON.stringify(result.vales).includes(other));
  equal(result.historialCertificado, false);
  deepEqual(report('ausente-' + suffix).vales, []);
});

test('detecta movimientos de vales sin documento, sin atribuirlos a otro tenant', () => {
  equal(report().movimientosValeSinDocumento, 1);
  equal(report(other).movimientosValeSinDocumento, 0);
  equal(report('ausente-' + suffix).movimientosValeSinDocumento, 0);
});

test('traslados: distingue trazas certificadas, legacy, reversos incompatibles y documentos sin evidencia', () => {
  const result = report();
  equal(result.totalTraslados, 8);
  const tr = name => result.traslados.find(t => t.traslado_id === tenant + '-' + name);
  for (const name of ['tr-ok', 'tr-partial', 'tr-cancel', 'tr-pending']) deepEqual(tr(name).alertas, []);
  ok(tr('tr-legacy').alertas.includes('TRAZA_NO_CERTIFICADA'));
  ok(tr('tr-bad-rev').alertas.includes('REVERSO_NO_COINCIDE'));
  ok(tr('tr-foreign').alertas.includes('RELACION_INVALIDA'));
  ok(tr('tr-missing').alertas.includes('MOVIMIENTO_CANTIDAD_DISTINTA'));
  equal(result.trasladosConAlertas, 4);
  equal(result.movimientosTrasladoSinDocumento, 2);
  equal(result.historialCertificado, false);
  ok(!JSON.stringify(result.traslados).includes(other));
  deepEqual(report('ausente-' + suffix).traslados, []);
  equal(report(other).movimientosTrasladoSinDocumento, 0);
});

test('mermas: distingue anulación documentada de huérfanos, historia legacy y costo incompatible', () => {
  const result = report();
  equal(result.totalMermasAuditadas, 7);
  equal(result.mermasConAlertas, 5);
  const m = name => result.mermas.find(x => x.merma_id === tenant + '-' + name);
  deepEqual(m('merma-ok').alertas, []);
  deepEqual(m('merma-reversed').alertas, []);
  equal(m('merma-reversed').documento_vigente, false);
  ok(m('merma-legacy').alertas.includes('TRAZA_NO_CERTIFICADA'));
  ok(m('merma-missing').alertas.includes('MOVIMIENTO_CANTIDAD_DISTINTA'));
  ok(m('merma-missing').alertas.includes('ESPEJO_NO_COINCIDE'));
  ok(m('merma-foreign').alertas.includes('RELACION_INVALIDA'));
  ok(m('merma-bad-rev').alertas.includes('REVERSO_NO_COINCIDE'));
  ok(m('merma-orphan').alertas.includes('SIN_DOCUMENTO_NI_ESPEJO'));
  ok(!JSON.stringify(result.mermas).includes(other));
  deepEqual(report('ausente-' + suffix).mermas, []);
});


test('ajustes manuales: separa historia sin evidencia y reversos incompatibles de los exactos', () => {
  const result = report();
  equal(result.totalAjustesManuales, 6);
  const a = name => result.ajustesManuales.find(x => x.ajuste_id === tenant + '-' + name);
  for (const name of ['adj-ok','adj-reversed']) deepEqual(a(name).alertas, []);
  ok(a('adj-legacy').alertas.includes('TRAZA_NO_CERTIFICADA'));
  ok(a('adj-missing').alertas.includes('MOVIMIENTO_CANTIDAD_DISTINTA'));
  ok(a('adj-bad-rev').alertas.includes('REVERSO_NO_COINCIDE'));
  ok(a('adj-unexpected').alertas.includes('REVERSO_NO_COINCIDE'));
  equal(result.movimientosAjusteSinDocumento, 1);
  equal(result.ajustesManualesConAlertas, 4);
  deepEqual(report('ausente-' + suffix).ajustesManuales, []);
});

test('conteos: valida referencias, pasadas, espejos y movimientos por línea sin certificar legacy', () => {
  const result = report();
  equal(result.totalConteos, 10);
  const c = name => result.conteos.find(x => x.conteo_id === tenant + '-' + name);
  for (const name of ['count-ok','count-cancel','count-zero']) deepEqual(c(name).alertas, []);
  ok(c('count-legacy').alertas.includes('TRAZA_NO_CERTIFICADA'));
  ok(c('count-missing').alertas.includes('MOVIMIENTO_CANTIDAD_DISTINTA'));
  ok(c('count-foreign').alertas.includes('RELACION_INVALIDA'));
  ok(c('count-capture').alertas.includes('CAPTURA_INCOMPLETA'));
  ok(c('count-capture').alertas.includes('AUTORES_NO_CERTIFICADOS'));
  ok(c('count-extra').alertas.includes('MOVIMIENTO_NO_VINCULADO'));
  equal(result.movimientosConteoSinDocumento, 1);
  ok(c('count-mirror').alertas.includes('ESPEJO_NO_COINCIDE'));
  ok(c('count-same-author').alertas.includes('AUTORES_NO_CERTIFICADOS'));
  equal(result.conteosConAlertas, 7);
  equal(result.historialCertificado, false);
  ok(!JSON.stringify(result.conteos).includes(other));
  deepEqual(report('ausente-' + suffix).conteos, []);
});

test('reposiciones: inventario de compras activas e históricas con vínculos explícitos, sin inferir fuentes', () => {
  const result = report();
  const r = name => result.reposiciones.find(x => x.compra_id === tenant + '-' + name);
  equal(result.totalReposiciones, 8);
  equal(result.reposicionesActivasSinLote, 5);
  equal(result.reposicionesConAlertas, 7);
  deepEqual(r('mapped').alertas, []);
  deepEqual([r('mapped').lote_id,r('mapped').moneda_lote,r('mapped').costo_lote],
    [tenant + '-mapped-lot','CUP',80]);
  deepEqual(r('legacy-direct').alertas, ['RESTOCK_SIN_LOTE']);
  deepEqual([r('legacy-direct').sku,r('legacy-direct').padre_id,r('legacy-direct').gasto_id,
    r('legacy-direct').cantidad_kardex,r('legacy-direct').lote_id],
    [null,null,tenant + '-legacy-direct-gasto',3,null]);
  equal(r('buy').padre_id, tenant + '-ok');
  equal(r('variant-buy').es_variante, true);
  equal(r('void').activa, false);
  ok(r('void').alertas.includes('REPOSICION_INACTIVA'));
  ok(r('bad-lot').alertas.includes('LOTE_DATOS_DISTINTOS'));
  ok(r('bad-lot').alertas.includes('KARDEX_SIN_EVIDENCIA'));
  ok(r('foreign-product').alertas.includes('PRODUCTO_NO_VINCULADO'));
  equal(r('foreign-product').producto_id, null);
  ok(r('foreign-expense').alertas.includes('GASTO_NO_VINCULADO'));
  equal(r('foreign-expense').gasto_id, null);
  equal(result.historialCertificado, false);
  ok(!JSON.stringify(result.reposiciones).includes(other));
  ok(!JSON.stringify(result.reposiciones).includes(tenant + '-restock-ambiguous'));
  equal(report(other).totalReposiciones, 1);
  deepEqual(report('ausente-' + suffix).reposiciones, []);
});

test('reposiciones: detecta sobreasignación y Kardex neto correcto con costo incorrecto sin reparar datos', () => {
  psql(['-v', 'a=' + tenant], `
    BEGIN;
    INSERT INTO "PuntoDeVenta" ("pvId","tenantId",nombre,"updatedAt")
    VALUES (:'a' || '-restock-pos',:'a','POS',now());
    INSERT INTO "Venta" ("ventaId","tenantId","puntoDeVentaId",cantidad,total,"updatedAt")
    VALUES (:'a' || '-restock-sale',:'a',:'a' || '-restock-pos',4,600,now());
    INSERT INTO venta_items (id,"ventaId","productoId",cantidad,"precioUnitario",total,"updatedAt")
    VALUES (:'a' || '-restock-item',:'a' || '-restock-sale',:'a' || '-restock-root',4,150,600,now());
    INSERT INTO purchase_allocations (id,"tenantId","ventaItemId","restockId","loteId",cantidad,
      "costoUnitarioSnapshot","fifoMonedaOrigen","fifoFechaFuente","updatedAt")
    SELECT :'a' || '-allocation',:'a',:'a' || '-restock-item',:'a' || '-mapped',id,4,80,'CUP',"createdAt",now()
    FROM "Lote" WHERE id=:'a' || '-mapped-lot';
    INSERT INTO "StockMoveLine" (id,"tenantId","productoTenantId","productoId","tipoOrigen","origenId",
      "tipoUbicacion","ubicacionId",cantidad,"costoUnitario","costoTotal")
    VALUES (:'a' || '-bad-lot-move',:'a',:'a',:'a' || '-restock-root','COMPRA',:'a' || '-bad-lot-gasto',
      'almacen',:'a' || '-wh',3,81,243);
    COMMIT;
  `);
  const snapshot = () => psql(['-v', 'a=' + tenant], `
    SELECT json_build_array(
      (SELECT json_agg(c ORDER BY c."compraProductoId") FROM "CompraProducto" c WHERE c."tenantId"=:'a'),
      (SELECT json_agg(l ORDER BY l.id) FROM "Lote" l WHERE l."tenantId"=:'a'),
      (SELECT json_agg(a ORDER BY a.id) FROM purchase_allocations a WHERE a."tenantId"=:'a'),
      (SELECT json_agg(m ORDER BY m.id) FROM "StockMoveLine" m WHERE m."tenantId"=:'a')
    );
  `);
  const before = snapshot();
  const rows = report().reposiciones;
  const result = rows.find(r => r.compra_id === tenant + '-mapped');
  deepEqual(result.alertas, ['FIFO_EXCEDE_CAPACIDAD']);
  deepEqual(rows.find(r => r.compra_id === tenant + '-bad-lot').alertas, ['KARDEX_DATOS_DISTINTOS','LOTE_DATOS_DISTINTOS']);
  deepEqual([result.cantidad_kardex, result.cantidad_asignada_observada, result.capacidad_base_lote], [3,4,3]);
  equal(snapshot(), before);
});

test('reposiciones: no certifica asignaciones con huella válida pero producto de venta distinto', () => {
  psql(['-v', 'a=' + tenant], `
    BEGIN;
    INSERT INTO venta_items (id,"ventaId","productoId",cantidad,"precioUnitario",total,"updatedAt")
    VALUES (:'a' || '-wrong-item',:'a' || '-restock-sale',:'a' || '-restock-ambiguous',1,150,150,now());
    INSERT INTO purchase_allocations (id,"tenantId","ventaItemId","restockId","loteId",cantidad,
      "costoUnitarioSnapshot","fifoMonedaOrigen","fifoFechaFuente","updatedAt")
    SELECT :'a' || '-wrong-allocation',:'a',:'a' || '-wrong-item',:'a' || '-mapped',id,1,80,'CUP',"createdAt",now()
    FROM "Lote" WHERE id=:'a' || '-mapped-lot';
    COMMIT;
  `);
  const r = report().reposiciones.find(x => x.compra_id === tenant + '-mapped');
  ok(r.alertas.includes('FIFO_PROCEDENCIA_INCOMPATIBLE'));
  equal(r.cantidad_asignada_observada, 5);
});


test('ventas: identifica cabecera legacy sin detalle sin señalar venta de servicios', () => {
  psql(['-v', 'a=' + tenant], `
    INSERT INTO "PuntoDeVenta" ("pvId","tenantId",nombre,"updatedAt") VALUES (:'a'||'-audit-sale-pv',:'a','POS',now());
    INSERT INTO "Venta" ("ventaId","tenantId","productoId",cantidad,total,"puntoDeVentaId","updatedAt")
      VALUES (:'a'||'-audit-legacy',:'a',:'a'||'-ok',2,200,:'a'||'-audit-sale-pv',now()),
             (:'a'||'-audit-services',:'a',NULL,0,200,:'a'||'-audit-sale-pv',now());
  `);
  const rows = report().ventas;
  deepEqual(rows.find(v => v.venta_id === tenant + '-audit-legacy').alertas, ['VENTA_SIN_DETALLE']);
  deepEqual(rows.find(v => v.venta_id === tenant + '-audit-services').alertas, []);
});


test('conciliación QA de disponible exige huella, no cambia físico/reserva y es idempotente', () => {
  const reconcile = fileURLToPath(new URL('../inventory-availability-reconcile-qa.sql', import.meta.url));
  // GitHub's local client URL forwards to a bridge IP. Run the guarded
  // mutation through loopback INSIDE the disposable PostgreSQL service,
  // rather than weakening the SQL's local-only restriction.
  const container = process.env.INVENTORY_QA_PG_CONTAINER;
  const run = extra => {
    const vars = ['-v', 'tenant_id=' + tenant, ...extra];
    if (!container) return JSON.parse(psql([...vars, '-f', reconcile]));
    ok(process.env.CI === 'true' && /^[a-f0-9]{64}$/.test(container));
    equal(url.hostname, '127.0.0.1');
    equal(url.port, '5432');
    equal(url.pathname, '/tcp_test_ci');
    equal(decodeURIComponent(url.username), 'test');
    const inside = (args, input) => execFileSync('docker', [
      'exec', '-i', '-e', 'PGPASSWORD', container, 'psql', '-XAtq', '-v', 'ON_ERROR_STOP=1',
      '-h', '127.0.0.1', '-U', 'test', '-d', 'tcp_test_ci', ...args,
    ], { input, encoding: 'utf8', env: { PATH: process.env.PATH, PGPASSWORD: decodeURIComponent(url.password) } }).trim();
    assertDisposableDatabaseIdentity(JSON.parse(inside(['-c', "SELECT json_build_object('databaseName', current_database(), 'roleName', current_user, 'serverPort', inet_server_port())"])), process.env);
    return JSON.parse(inside([...vars, '-f', '-'], readFileSync(reconcile, 'utf8')));
  };
  const broken = () => report().ubicaciones.find(x => x.producto_id === tenant + '-broken');
  const initial = broken();
  const plan = run([]);
  equal(plan.candidates, 1);
  equal(plan.applied, 0);
  equal(broken().disponible, 5);
  throws(() => run(['-v', 'apply=true', '-v', 'expected_count=1', '-v', 'expected_fingerprint=incorrecta']));
  equal(broken().disponible, 5);
  const result = run(['-v', 'apply=true', '-v', 'expected_count=1', '-v', 'expected_fingerprint=' + plan.fingerprint]);
  equal(result.applied, 1);
  deepEqual([broken().fisico, broken().reservado, broken().disponible], [initial.fisico, initial.reservado, 4]);
  equal(report(other).ubicaciones[0].disponible, 90);
  equal(run([]).candidates, 0);
  throws(() => run(['-v', 'apply=true', '-v', 'expected_count=1', '-v', 'expected_fingerprint=' + plan.fingerprint]));
  psql(['-v', 'a=' + tenant], `UPDATE "StockUbicacion" SET "cantidadReservada"=5
    WHERE "tenantId"=:'a' AND "productoId"=:'a'||'-pos-only'`);
  const invalid = run([]);
  equal(invalid.candidates, 0);
  equal(invalid.invalid, 1);
});
