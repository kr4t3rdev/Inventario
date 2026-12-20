-- Reporte diagnóstico por empresa. Usar con psql -XAtq -v tenant_id=... -f ...
-- No certifica un saldo histórico ni corrige diferencias.
\set ON_ERROR_STOP on

BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout = '20s';
SET LOCAL lock_timeout = '2s';

WITH corte AS (
  SELECT transaction_timestamp() AS ts
),
productos AS (
  SELECT id, sku, "unidadId", "almacenId", stock, "productoPadreId", "esVariante", "plantillaId"
  FROM public."Producto"
  WHERE "tenantId" = :'tenant_id'
),
saldos AS (
  SELECT s."productoId", s."tipoUbicacion", s."ubicacionId", s.cantidad,
    s."cantidadReservada", s."cantidadDisponible"
  FROM public."StockUbicacion" s JOIN productos p ON p.id = s."productoId"
  WHERE s."tenantId" = :'tenant_id'
),
detalle AS (
  SELECT d."productoId", 'almacen' AS "tipoUbicacion", d."almacenId" AS "ubicacionId",
    sum(d.cantidad) AS cantidad
  FROM public."StockUbicacionDetalle" d JOIN productos p ON p.id = d."productoId"
  WHERE d."tenantId" = :'tenant_id'
  GROUP BY d."productoId", d."almacenId"
),
kardex AS (
  SELECT m."productoId", m."tipoUbicacion", m."ubicacionId", sum(m.cantidad) AS cantidad,
    bool_or(m."tipoOrigen" = 'INVENTARIO_INICIAL') AS apertura
  FROM public."StockMoveLine" m JOIN productos p ON p.id = m."productoId" CROSS JOIN corte
  WHERE m."tenantId" = :'tenant_id' AND m."productoTenantId" = :'tenant_id'
    AND m."createdAt" <= corte.ts AT TIME ZONE 'UTC'
  GROUP BY m."productoId", m."tipoUbicacion", m."ubicacionId"
),
claves AS (
  SELECT "productoId", "tipoUbicacion", "ubicacionId" FROM saldos
  UNION SELECT "productoId", "tipoUbicacion", "ubicacionId" FROM detalle
  UNION SELECT "productoId", "tipoUbicacion", "ubicacionId" FROM kardex
  UNION SELECT id, 'almacen', "almacenId" FROM productos WHERE stock <> 0
),
ubicaciones AS (
  SELECT p.id AS producto_id, p.sku, p."unidadId" AS unidad_base_id,
    c."tipoUbicacion" AS tipo_ubicacion, c."ubicacionId" AS ubicacion_id,
    s.cantidad AS fisico, s."cantidadReservada" AS reservado,
    s."cantidadDisponible" AS disponible, d.cantidad AS detalle_fisico,
    k.cantidad AS kardex_observado, s.cantidad - k.cantidad AS delta_kardex,
    coalesce(k.apertura, false) AS apertura_observada,
    CASE WHEN c."tipoUbicacion" = 'almacen' AND c."ubicacionId" = p."almacenId"
      THEN p.stock END AS stock_legado_almacen,
    array_remove(ARRAY[
      CASE WHEN s."productoId" IS NULL THEN 'SALDO_NO_REGISTRADO' END,
      CASE WHEN s."cantidadDisponible"::bigint <> s.cantidad::bigint - s."cantidadReservada"
        OR s.cantidad < 0 OR s."cantidadReservada" < 0 OR s."cantidadReservada" > s.cantidad
        THEN 'DISPONIBLE_INCONSISTENTE' END,
      CASE WHEN d.cantidad > s.cantidad THEN 'DETALLE_EXCEDE_AGREGADO' END,
      CASE WHEN c."tipoUbicacion" = 'almacen' AND c."ubicacionId" = p."almacenId"
        AND p.stock <> s.cantidad THEN 'PROYECCION_LEGADA_DISTINTA' END,
      CASE WHEN k.cantidad <> s.cantidad THEN 'KARDEX_OBSERVADO_DISTINTO' END
    ], NULL) AS alertas
  FROM claves c JOIN productos p ON p.id = c."productoId"
  LEFT JOIN saldos s USING ("productoId", "tipoUbicacion", "ubicacionId")
  LEFT JOIN detalle d USING ("productoId", "tipoUbicacion", "ubicacionId")
  LEFT JOIN kardex k USING ("productoId", "tipoUbicacion", "ubicacionId")
),
-- Señales de revisión, no equivalencias entre productos ni evidencia de lote ausente.
candidatos AS (
  SELECT hijo.id AS producto_id, padre.id AS padre_id, count(*) AS compras_activas
  FROM productos hijo JOIN productos padre ON padre.id = hijo."productoPadreId"
  JOIN public."CompraProducto" c ON c."productoId" = hijo.id
  WHERE c."tenantId" = :'tenant_id' AND c."tipoOperacion" = 'RESTOCK'
    AND c."deletedAt" IS NULL AND c.estado <> 'ANULADA'
    AND NOT hijo."esVariante" AND hijo."plantillaId" IS NULL
    AND NOT padre."esVariante" AND padre."plantillaId" IS NULL
    AND padre."productoPadreId" IS NULL
  GROUP BY hijo.id, padre.id
)
SELECT json_build_object(
  'empresaEncontrada', EXISTS (SELECT 1 FROM public.tenants WHERE "tenantId" = :'tenant_id'),
  'corte', corte.ts, 'soloLectura', current_setting('transaction_read_only') = 'on',
  'historialCertificado', false,
  'totalUbicaciones', (SELECT count(*) FROM ubicaciones),
  'ubicacionesConAlertas', (SELECT count(*) FROM ubicaciones WHERE cardinality(alertas) > 0),
  'totalCandidatos', (SELECT count(*) FROM candidatos),
  'ubicaciones', coalesce((SELECT json_agg(u ORDER BY cardinality(u.alertas) DESC,
    u.producto_id, u.tipo_ubicacion, u.ubicacion_id)
    FROM (SELECT * FROM ubicaciones ORDER BY cardinality(alertas) DESC,
      producto_id, tipo_ubicacion, ubicacion_id LIMIT 500) u), '[]'::json),
  'candidatos', coalesce((SELECT json_agg(c ORDER BY c.producto_id, c.padre_id)
    FROM (SELECT * FROM candidatos ORDER BY producto_id, padre_id LIMIT 500) c), '[]'::json)
)
FROM corte;

COMMIT;
