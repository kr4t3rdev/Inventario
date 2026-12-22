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
),
-- Vales: la presencia de movimientos netos no acredita el reverso de cada línea.
vales_base AS (
  SELECT v."valeSalidaId", lower(v.estado) AS estado
  FROM public."ValeSalida" v WHERE v."tenantId" = :'tenant_id'
),
vale_lineas AS (
  SELECT i.*, (i."tenantId" = :'tenant_id' AND p.id IS NOT NULL
    AND a."almacenId" IS NOT NULL AND i.cantidad > 0
    AND i."sourceTipoUbicacion" IS NOT DISTINCT FROM 'almacen') AS valida
  FROM public."ValeSalidaItem" i JOIN vales_base v USING ("valeSalidaId")
  LEFT JOIN productos p ON p.id = i."productoId"
  LEFT JOIN public."Almacen" a ON a."almacenId" = i."sourceUbicacionId" AND a."tenantId" = :'tenant_id'
),
vale_mov AS (
  SELECT m.* FROM public."StockMoveLine" m JOIN vales_base v ON v."valeSalidaId" = m."origenId"
  CROSS JOIN corte
  WHERE m."tenantId" = :'tenant_id' AND m."tipoOrigen" = 'PRODUCCION'
    AND m."createdAt" <= corte.ts AT TIME ZONE 'UTC'
),
vale_vinculos AS (
  SELECT i."valeSalidaItemId" AS item_id, i."valeSalidaId" AS vale_id, m.*,
    (i.valida AND m."productoTenantId" = :'tenant_id' AND m."productoId" = i."productoId"
      AND m."tipoUbicacion" = 'almacen' AND m."ubicacionId" = i."sourceUbicacionId"
      AND m."ubicacionHijaId" IS NOT NULL AND m."costoTotal"::bigint = m.cantidad::bigint * m."costoUnitario") AS coherente
  FROM vale_lineas i JOIN vale_mov m ON m."origenId" = i."valeSalidaId"
    AND starts_with(regexp_replace(m.secuencia, '^REV-', ''), 'VALE-' || i."valeSalidaItemId" || '-')
    AND substring(regexp_replace(m.secuencia, '^REV-', '') FROM length('VALE-' || i."valeSalidaItemId" || '-') + 1) ~ '^[0-9]+$'
),
vale_salidas AS (
  SELECT * FROM vale_vinculos WHERE coherente AND cantidad < 0 AND starts_with(secuencia, 'VALE-')
),
vale_reversos AS (
  SELECT * FROM vale_vinculos WHERE coherente AND cantidad > 0 AND starts_with(secuencia, 'REV-VALE-')
),
vale_pares AS (
  SELECT o.id AS salida_id, r.id AS reverso_id
  FROM vale_salidas o JOIN vale_reversos r ON r.item_id = o.item_id
    AND r.secuencia = 'REV-' || o.secuencia AND r."ubicacionHijaId" = o."ubicacionHijaId"
    AND r.cantidad::bigint = -o.cantidad::bigint AND r."costoUnitario" = o."costoUnitario"
),
vale_resumen AS (
  SELECT v."valeSalidaId" AS vale_id, v.estado,
    array_remove(ARRAY[
      CASE WHEN NOT EXISTS (SELECT 1 FROM vale_lineas i WHERE i."valeSalidaId" = v."valeSalidaId") THEN 'VALE_SIN_LINEAS' END,
      CASE WHEN EXISTS (SELECT 1 FROM vale_lineas i WHERE i."valeSalidaId" = v."valeSalidaId" AND NOT i.valida) THEN 'RELACION_INVALIDA' END,
      CASE WHEN EXISTS (SELECT 1 FROM vale_lineas i WHERE i."valeSalidaId" = v."valeSalidaId" AND i.valida
        AND NOT EXISTS (SELECT 1 FROM vale_salidas m WHERE m.item_id = i."valeSalidaItemId")) THEN 'SALIDA_SIN_EVIDENCIA' END,
      CASE WHEN EXISTS (SELECT 1 FROM vale_lineas i JOIN vale_salidas m ON m.item_id = i."valeSalidaItemId"
        WHERE i."valeSalidaId" = v."valeSalidaId" GROUP BY i."valeSalidaItemId", i.cantidad HAVING -sum(m.cantidad) <> i.cantidad) THEN 'SALIDA_CANTIDAD_DISTINTA' END,
      CASE WHEN EXISTS (SELECT 1 FROM vale_mov m WHERE m."origenId" = v."valeSalidaId"
        AND NOT EXISTS (SELECT 1 FROM vale_salidas o WHERE o.id = m.id)
        AND NOT EXISTS (SELECT 1 FROM vale_reversos r WHERE r.id = m.id)) THEN 'MOVIMIENTO_NO_VINCULADO' END,
      CASE WHEN v.estado = 'anulada' AND (
        EXISTS (SELECT 1 FROM vale_salidas o WHERE o.vale_id = v."valeSalidaId"
          AND NOT EXISTS (SELECT 1 FROM vale_pares p WHERE p.salida_id = o.id))
        OR EXISTS (SELECT 1 FROM vale_reversos r WHERE r.vale_id = v."valeSalidaId"
          AND NOT EXISTS (SELECT 1 FROM vale_pares p WHERE p.reverso_id = r.id))) THEN 'REVERSO_NO_COINCIDE' END,
      CASE WHEN v.estado <> 'anulada' AND EXISTS (SELECT 1 FROM vale_mov m WHERE m."origenId" = v."valeSalidaId"
        AND (m.cantidad > 0 OR starts_with(m.secuencia, 'REV-'))) THEN 'REVERSO_INESPERADO' END,
      CASE WHEN v.estado NOT IN ('completada','completado','anulada','pendiente') THEN 'ESTADO_NO_RECONOCIDO' END
    ], NULL) AS alertas
  FROM vales_base v
),
-- Los movimientos antiguos de almacén podían recibir la hoja General por
-- defecto. Solo las secuencias HOJA explícitas identifican un delta certificado.
traslados_base AS (
  SELECT t."transferenciaId" AS traslado_id, t."productoId", t.estado, t.cantidad, t."cantidadRecibida",
    t."deletedAt", coalesce(t."origenId", t."puntoDeVentaOrigenId") AS origen,
    coalesce(t."destinoId", t."puntoDeVentaDestinoId") AS destino,
    CASE WHEN t."origenId" IS NOT NULL THEN 'almacen' ELSE 'punto_venta' END AS tipo_origen,
    CASE WHEN t."destinoId" IS NOT NULL THEN 'almacen' ELSE 'punto_venta' END AS tipo_destino,
    CASE WHEN t.estado = 'COMPLETADA' THEN coalesce(t."cantidadRecibida",t.cantidad)
      WHEN t.estado = 'PARCIAL' THEN coalesce(t."cantidadRecibida",0) ELSE 0 END AS movida,
    (p.id IS NOT NULL AND
      ((a1."almacenId" IS NOT NULL AND t."puntoDeVentaOrigenId" IS NULL) OR
       (p1."pvId" IS NOT NULL AND t."origenId" IS NULL)) AND
      ((a2."almacenId" IS NOT NULL AND t."puntoDeVentaDestinoId" IS NULL) OR
       (p2."pvId" IS NOT NULL AND t."destinoId" IS NULL)) AND
      NOT (coalesce(t."origenId",t."puntoDeVentaOrigenId") = coalesce(t."destinoId",t."puntoDeVentaDestinoId")
        AND (t."origenId" IS NULL) = (t."destinoId" IS NULL))) AS relacion_valida
  FROM public."Transferencia" t
  LEFT JOIN productos p ON p.id = t."productoId"
  LEFT JOIN public."Almacen" a1 ON a1."almacenId" = t."origenId" AND a1."tenantId" = :'tenant_id'
  LEFT JOIN public."Almacen" a2 ON a2."almacenId" = t."destinoId" AND a2."tenantId" = :'tenant_id'
  LEFT JOIN public."PuntoDeVenta" p1 ON p1."pvId" = t."puntoDeVentaOrigenId" AND p1."tenantId" = :'tenant_id'
  LEFT JOIN public."PuntoDeVenta" p2 ON p2."pvId" = t."puntoDeVentaDestinoId" AND p2."tenantId" = :'tenant_id'
  WHERE t."tenantId" = :'tenant_id'
),
traslado_mov AS (
  SELECT m.*, starts_with(m.secuencia, 'REV-') AS reverso,
    m.secuencia ~ '^(REV-)?(SALIDA|ENTRADA)-[0-9]+-HOJA-[0-9]+$' AS traza,
    (p.id IS NOT NULL AND m."productoTenantId" = :'tenant_id' AND
      m."costoUnitario" >= 0 AND m."costoTotal"::bigint = m.cantidad::bigint * m."costoUnitario" AND
      ((m.secuencia ~ '^(SALIDA|REV-ENTRADA)-[0-9]+(-HOJA-[0-9]+)?$' AND m.cantidad < 0) OR
       (m.secuencia ~ '^(ENTRADA|REV-SALIDA)-[0-9]+(-HOJA-[0-9]+)?$' AND m.cantidad > 0)) AND
      ((m."tipoUbicacion" = 'almacen' AND a."almacenId" IS NOT NULL AND
         (m."ubicacionHijaId" IS NULL OR u.id IS NOT NULL) AND
         (m.secuencia !~ '-HOJA-[0-9]+$' OR u.id IS NOT NULL)) OR
       (m."tipoUbicacion" = 'punto_venta' AND pv."pvId" IS NOT NULL AND m."ubicacionHijaId" IS NULL))) AS valida
  FROM public."StockMoveLine" m JOIN traslados_base t ON t.traslado_id = m."origenId" CROSS JOIN corte
  LEFT JOIN productos p ON p.id = m."productoId"
  LEFT JOIN public."Almacen" a ON a."almacenId" = m."ubicacionId" AND a."tenantId" = :'tenant_id'
  LEFT JOIN public."PuntoDeVenta" pv ON pv."pvId" = m."ubicacionId" AND pv."tenantId" = :'tenant_id'
  LEFT JOIN public."Ubicacion" u ON u.id = m."ubicacionHijaId" AND u."almacenId" = m."ubicacionId"
    AND u."tenantId" = :'tenant_id' AND u.tipo = 'HOJA'
    AND NOT EXISTS (SELECT 1 FROM public."Ubicacion" h WHERE h."tenantId" = :'tenant_id'
      AND h."almacenId" = u."almacenId" AND h."parentId" = u.id)
  WHERE m."tenantId" = :'tenant_id' AND m."tipoOrigen" = 'TRANSFERENCIA'
    AND m."createdAt" <= corte.ts AT TIME ZONE 'UTC'
),
traslado_pares AS (
  SELECT o.id AS original_id, r.id AS reverso_id
  FROM traslado_mov o JOIN traslado_mov r ON r."origenId" = o."origenId"
    AND r.secuencia = 'REV-' || o.secuencia AND r."productoId" = o."productoId"
    AND r."tipoUbicacion" = o."tipoUbicacion" AND r."ubicacionId" = o."ubicacionId"
    AND r."ubicacionHijaId" IS NOT DISTINCT FROM o."ubicacionHijaId"
    AND r.cantidad::bigint = -o.cantidad::bigint AND r."costoUnitario" = o."costoUnitario"
  WHERE o.valida AND r.valida AND NOT o.reverso AND r.reverso
),
traslado_balance AS (
  SELECT m."origenId" AS traslado_id, count(*) AS movimientos,
    bool_or(NOT m.valida) AS movimiento_invalido,
    bool_or(NOT m.traza) AS sin_traza,
    bool_or(m.reverso AND r.reverso_id IS NULL) AS reverso_incompatible,
    count(*) FILTER (WHERE NOT m.reverso AND o.original_id IS NULL) AS activos,
    count(*) FILTER (WHERE NOT m.reverso AND o.original_id IS NULL AND
      (m."productoId" <> t."productoId" OR NOT m.valida OR
       NOT ((m.cantidad < 0 AND m."tipoUbicacion" = t.tipo_origen AND m."ubicacionId" = t.origen) OR
            (m.cantidad > 0 AND m."tipoUbicacion" = t.tipo_destino AND m."ubicacionId" = t.destino)))) AS activos_invalidos,
    coalesce(sum(-m.cantidad::bigint) FILTER (WHERE NOT m.reverso AND o.original_id IS NULL AND m.cantidad < 0),0) AS salida_activa,
    coalesce(sum(m.cantidad::bigint) FILTER (WHERE NOT m.reverso AND o.original_id IS NULL AND m.cantidad > 0),0) AS entrada_activa
  FROM traslado_mov m JOIN traslados_base t ON t.traslado_id = m."origenId"
  LEFT JOIN traslado_pares o ON o.original_id = m.id
  LEFT JOIN traslado_pares r ON r.reverso_id = m.id
  GROUP BY m."origenId"
),
traslado_resumen AS (
  SELECT t.traslado_id, t.estado, t.movida AS unidades_esperadas,
    coalesce(b.salida_activa,0) AS salida_activa, coalesce(b.entrada_activa,0) AS entrada_activa,
    array_remove(ARRAY[
      CASE WHEN NOT coalesce(t.relacion_valida,false) THEN 'RELACION_INVALIDA' END,
      CASE WHEN t.cantidad <= 0 OR t."cantidadRecibida" < 0 OR t."cantidadRecibida" > t.cantidad
        OR (t.estado = 'PARCIAL' AND coalesce(t."cantidadRecibida",0) <= 0) THEN 'CANTIDAD_DOCUMENTO_INVALIDA' END,
      CASE WHEN b.movimiento_invalido THEN 'MOVIMIENTO_INVALIDO' END,
      CASE WHEN b.sin_traza THEN 'TRAZA_NO_CERTIFICADA' END,
      CASE WHEN b.reverso_incompatible OR (t.estado = 'CANCELADA' AND b.activos > 0) THEN 'REVERSO_NO_COINCIDE' END,
      CASE WHEN b.activos_invalidos > 0 THEN 'MOVIMIENTO_NO_VINCULADO' END,
      CASE WHEN coalesce(b.salida_activa,0) <> t.movida OR coalesce(b.entrada_activa,0) <> t.movida
        THEN 'MOVIMIENTO_CANTIDAD_DISTINTA' END,
      CASE WHEN t.estado = 'CANCELADA' AND b.movimientos IS NULL THEN 'CANCELADO_SIN_EVIDENCIA' END,
      CASE WHEN t.estado NOT IN ('PENDIENTE','APROBADA','EN_TRANSITO','PARCIAL','COMPLETADA','CANCELADA','RECHAZADA')
        OR (t."deletedAt" IS NOT NULL AND t.estado <> 'CANCELADA') THEN 'ESTADO_NO_RECONOCIDO' END
    ], NULL) AS alertas
  FROM traslados_base t LEFT JOIN traslado_balance b USING (traslado_id)
)

SELECT json_build_object(
  'empresaEncontrada', EXISTS (SELECT 1 FROM public.tenants WHERE "tenantId" = :'tenant_id'),
  'corte', corte.ts, 'soloLectura', current_setting('transaction_read_only') = 'on',
  'historialCertificado', false,
  'totalUbicaciones', (SELECT count(*) FROM ubicaciones),
  'ubicacionesConAlertas', (SELECT count(*) FROM ubicaciones WHERE cardinality(alertas) > 0),
  'movimientosValeSinDocumento', (SELECT count(*) FROM public."StockMoveLine" m
    WHERE m."tenantId" = :'tenant_id' AND m."tipoOrigen" = 'PRODUCCION'
      AND m."createdAt" <= corte.ts AT TIME ZONE 'UTC'
      AND (starts_with(m.secuencia, 'VALE-') OR starts_with(m.secuencia, 'REV-VALE-'))
      AND NOT EXISTS (SELECT 1 FROM vales_base v WHERE v."valeSalidaId" = m."origenId")),
  'totalVales', (SELECT count(*) FROM vale_resumen),
  'valesConAlertas', (SELECT count(*) FROM vale_resumen WHERE cardinality(alertas) > 0),
  'vales', coalesce((SELECT json_agg(v ORDER BY cardinality(v.alertas) DESC, v.vale_id)
    FROM (SELECT * FROM vale_resumen ORDER BY cardinality(alertas) DESC, vale_id LIMIT 500) v), '[]'::json),
  'movimientosTrasladoSinDocumento', (SELECT count(*) FROM public."StockMoveLine" m
    WHERE m."tenantId" = :'tenant_id' AND m."tipoOrigen" = 'TRANSFERENCIA'
      AND m."createdAt" <= corte.ts AT TIME ZONE 'UTC'
      AND NOT EXISTS (SELECT 1 FROM traslados_base t WHERE t.traslado_id = m."origenId")),
  'totalTraslados', (SELECT count(*) FROM traslado_resumen),
  'trasladosConAlertas', (SELECT count(*) FROM traslado_resumen WHERE cardinality(alertas) > 0),
  'traslados', coalesce((SELECT json_agg(t ORDER BY cardinality(t.alertas) DESC, t.traslado_id)
    FROM (SELECT * FROM traslado_resumen ORDER BY cardinality(alertas) DESC, traslado_id LIMIT 500) t), '[]'::json),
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
