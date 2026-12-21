import { deepEqual, equal, ok } from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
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
      NULL, false FROM (VALUES ('ok', 10), ('broken', 8), ('orphan', 0)) x(n, qty);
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
