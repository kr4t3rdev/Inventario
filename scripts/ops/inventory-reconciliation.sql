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
claves_fuentes AS (
  SELECT "productoId", "tipoUbicacion", "ubicacionId" FROM saldos
  UNION SELECT "productoId", "tipoUbicacion", "ubicacionId" FROM detalle
  UNION SELECT "productoId", "tipoUbicacion", "ubicacionId" FROM kardex
), claves AS (
  SELECT * FROM claves_fuentes
  -- Producto.stock is a compatibility total, not proof of stock in its default warehouse.
  UNION SELECT p.id, 'almacen', p."almacenId" FROM productos p WHERE p.stock <> 0
    AND NOT EXISTS (SELECT 1 FROM claves_fuentes f WHERE f."productoId" = p.id)
), saldos_totales AS (
  SELECT "productoId", sum(cantidad::bigint) AS total FROM saldos GROUP BY "productoId"
), ubicaciones AS (
  SELECT p.id AS producto_id, p.sku, p."unidadId" AS unidad_base_id,
    c."tipoUbicacion" AS tipo_ubicacion, c."ubicacionId" AS ubicacion_id,
    s.cantidad AS fisico, s."cantidadReservada" AS reservado,
    s."cantidadDisponible" AS disponible, d.cantidad AS detalle_fisico,
    k.cantidad AS kardex_observado, s.cantidad - k.cantidad AS delta_kardex,
    coalesce(k.apertura, false) AS apertura_observada,
    p.stock AS stock_legado_total, st.total AS stock_fisico_total,
    array_remove(ARRAY[
      CASE WHEN s."productoId" IS NULL THEN 'SALDO_NO_REGISTRADO' END,
      CASE WHEN s."cantidadDisponible"::bigint <> s.cantidad::bigint - s."cantidadReservada"
        OR s.cantidad < 0 OR s."cantidadReservada" < 0 OR s."cantidadReservada" > s.cantidad
        THEN 'DISPONIBLE_INCONSISTENTE' END,
      CASE WHEN d.cantidad > s.cantidad THEN 'DETALLE_EXCEDE_AGREGADO' END,
      CASE WHEN st.total IS NOT NULL AND p.stock <> st.total AND s."productoId" IS NOT NULL
        AND row_number() OVER (PARTITION BY p.id ORDER BY (s."productoId" IS NOT NULL) DESC,
          (c."tipoUbicacion" = 'almacen' AND c."ubicacionId" = p."almacenId") DESC NULLS LAST,
          c."tipoUbicacion", c."ubicacionId") = 1 THEN 'PROYECCION_LEGADA_DISTINTA' END,
      CASE WHEN k.cantidad <> s.cantidad THEN 'KARDEX_OBSERVADO_DISTINTO' END
    ], NULL) AS alertas
  FROM claves c JOIN productos p ON p.id = c."productoId"
  LEFT JOIN saldos s USING ("productoId", "tipoUbicacion", "ubicacionId")
  LEFT JOIN detalle d USING ("productoId", "tipoUbicacion", "ubicacionId")
  LEFT JOIN kardex k USING ("productoId", "tipoUbicacion", "ubicacionId")
  LEFT JOIN saldos_totales st ON st."productoId" = p.id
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
-- RESTOCK: relaciones explícitas, nunca coincidencias de nombre/SKU ni saldos actuales.
reposiciones AS (
  SELECT c."compraProductoId" AS compra_id, p.id AS producto_id, p.sku,
    padre.id AS padre_id, p."esVariante" AS es_variante, p."plantillaId" IS NOT NULL AS tiene_plantilla,
    c.estado, (c."deletedAt" IS NULL AND c.estado <> 'ANULADA') AS activa,
    c."fechaCompra" AS fecha_compra, c.cantidad AS cantidad_compra, c."precioUnitario" AS costo_compra,
    g."gastoCompraId" AS gasto_id, g.cantidad AS cantidad_gasto, g."precioUnitario" AS costo_gasto,
    l.id AS lote_id, l."cantidadInicial" AS cantidad_lote, l."cantidadDisponible" AS capacidad_base_lote,
    l."monedaRestock" AS moneda_lote, l."costoRestock" AS costo_lote, k.cantidad AS cantidad_kardex,
    k.movimientos AS movimientos_kardex, a.cantidad AS cantidad_asignada_observada, rev.certificada AS reversion_certificada,
    array_remove(ARRAY[
      CASE WHEN (c."deletedAt" IS NOT NULL OR c.estado = 'ANULADA') AND NOT rev.certificada THEN 'REPOSICION_INACTIVA' END,
      CASE WHEN c.estado = 'ANULADA' AND NOT rev.certificada THEN 'REVERSION_NO_CERTIFICADA' END,
      CASE WHEN c.estado NOT IN ('PENDIENTE','PAGADA','ANULADA') THEN 'ESTADO_NO_RECONOCIDO' END,
      CASE WHEN p.id IS NULL THEN 'PRODUCTO_NO_VINCULADO' END,
      CASE WHEN p."productoPadreId" IS NOT NULL AND padre.id IS NULL THEN 'PADRE_NO_VINCULADO' END,
      CASE WHEN c.cantidad <= 0 OR c."precioUnitario" < 0
        OR c.total::numeric <> c.cantidad::numeric * c."precioUnitario" THEN 'COMPRA_DATOS_INVALIDOS' END,
      CASE WHEN g."gastoCompraId" IS NULL THEN 'GASTO_NO_VINCULADO' END,
      CASE WHEN g."gastoCompraId" IS NOT NULL AND (
        (g."deletedAt" IS NOT NULL AND NOT rev.certificada) OR g.cantidad <> c.cantidad OR g."precioUnitario" <> c."precioUnitario"
        OR g.total <> c.total OR g."vendorId" <> c."proveedorId") THEN 'GASTO_DATOS_DISTINTOS' END,
      CASE WHEN k.movimientos = 0 THEN 'KARDEX_SIN_EVIDENCIA'
        WHEN NOT rev.certificada AND (k.cantidad IS DISTINCT FROM c.cantidad::bigint OR NOT k.coherente) THEN 'KARDEX_DATOS_DISTINTOS' END,
      CASE WHEN l.id IS NULL THEN 'RESTOCK_SIN_LOTE'
        WHEN l."cantidadInicial" <> c.cantidad OR l."costoRestock" IS DISTINCT FROM c."precioUnitario"::numeric
          OR l."createdAt" <> c."fechaCompra" THEN 'LOTE_DATOS_DISTINTOS' END,
      CASE WHEN a.cantidad > l."cantidadDisponible" THEN 'FIFO_EXCEDE_CAPACIDAD' END,
      CASE WHEN a.cantidad > 0 AND NOT a.coherente THEN 'FIFO_PROCEDENCIA_INCOMPATIBLE' END
    ], NULL) AS alertas
  FROM public."CompraProducto" c CROSS JOIN corte
  LEFT JOIN productos p ON p.id = c."productoId"
  LEFT JOIN productos padre ON padre.id = p."productoPadreId"
  LEFT JOIN public."GastoCompra" g ON g."gastoCompraId" = c."gastoCompraId"
    AND g."tenantId" = c."tenantId" AND g."productoId" = p.id
  LEFT JOIN public."Lote" l ON l."restockId" = c."compraProductoId"
    AND l."tenantId" = c."tenantId" AND l."productoId" = p.id
  LEFT JOIN LATERAL (
    SELECT count(*) AS movimientos, sum(m.cantidad) AS cantidad,
      bool_and(m."productoTenantId" = c."tenantId" AND m."productoId" = p.id
        AND m.cantidad > 0 AND m."costoUnitario" = c."precioUnitario"
        AND m."costoTotal"::numeric = m.cantidad::numeric * m."costoUnitario"
        AND m."tipoUbicacion" = 'almacen') AS coherente
    FROM public."StockMoveLine" m WHERE m."tenantId" = c."tenantId"
      AND m."tipoOrigen" = 'COMPRA' AND m."origenId" = g."gastoCompraId"
      AND m."createdAt" <= corte.ts AT TIME ZONE 'UTC'
  ) k ON true
  LEFT JOIN LATERAL (
    SELECT coalesce(sum(a.cantidad), 0) AS cantidad,
      bool_and(coalesce(v."ventaId" IS NOT NULL AND i."productoId" = p.id
        AND a."costoUnitarioSnapshot" IS NOT DISTINCT FROM l."costoRestock"
        AND a."fifoMonedaOrigen" IS NOT DISTINCT FROM l."monedaRestock"
        AND a."fifoFechaFuente" IS NOT DISTINCT FROM l."createdAt", false)) AS coherente
    FROM public.purchase_allocations a
    LEFT JOIN public.venta_items i ON i.id = a."ventaItemId"
    LEFT JOIN public."Venta" v ON v."ventaId" = i."ventaId" AND v."tenantId" = c."tenantId"
    WHERE a."tenantId" = c."tenantId" AND a."restockId" = c."compraProductoId" AND a."loteId" = l.id
  ) a ON true
  LEFT JOIN LATERAL (
    SELECT (c.estado = 'ANULADA' AND c."deletedAt" IS NULL AND l."cantidadDisponible" = 0
      AND l."restockReversalSnapshot"->'hoja'->>'id' IS NOT NULL AND k.movimientos = 2 AND a.cantidad = 0
      AND EXISTS (
        SELECT 1 FROM public."CuentaPorPagar" d
        JOIN public."StockMoveLine" m ON m."tenantId" = c."tenantId" AND m.id = l."restockReversalSnapshot"->>'movimientoId'
        JOIN public."StockMoveLine" r ON r."tenantId" = m."tenantId" AND r."productoId" = m."productoId"
          AND r."tipoOrigen" = m."tipoOrigen" AND r."origenId" = m."origenId" AND r."tipoUbicacion" = m."tipoUbicacion"
          AND r."ubicacionId" = m."ubicacionId" AND r."ubicacionHijaId" = m."ubicacionHijaId" AND r.secuencia = 'REV-' || m.secuencia
        JOIN public.auditoria_movimientos_inventario ar ON ar."movimientoId" = r.id AND ar."tenantId" = r."tenantId"
        JOIN public.auditoria_escrituras_inventario ae ON ae."tenantId" = ar."tenantId" AND ae.transaccion = ar.transaccion
          AND ae."productoId" = r."productoId" AND ae."ubicacionId" = r."ubicacionId"
          AND ae."cantidadAntes" - ae."cantidadDespues" = c.cantidad
        WHERE d."tenantId" = c."tenantId" AND d."cuentaPorPagarId" = c."cuentaPorPagarId" AND d."gastoCompraId" = g."gastoCompraId"
          AND g."deletedAt" IS NOT NULL AND g."deletedAt" = d."deletedAt" AND d."montoPagado" = 0
          AND m."productoId" = p.id AND m."tipoOrigen" = 'COMPRA' AND m."origenId" = g."gastoCompraId" AND m.cantidad = c.cantidad
          AND m."ubicacionHijaId" = l."restockReversalSnapshot"->>'ubicacionHijaId'
          AND m."costoUnitario" = c."precioUnitario" AND r.cantidad = -m.cantidad
          AND r."costoUnitario" = m."costoUnitario" AND r."costoTotal" = -m."costoTotal"
          AND NOT EXISTS (SELECT 1 FROM public."PagoCuentaPorPagar" x WHERE x."cuentaPorPagarId" = d."cuentaPorPagarId")
          AND NOT EXISTS (SELECT 1 FROM public."ReconciliacionGasto" x WHERE x."gastoCompraId" = g."gastoCompraId" OR x."cuentaPorPagarId" = d."cuentaPorPagarId")
      )) IS TRUE AS certificada
  ) rev ON true
  WHERE c."tenantId" = :'tenant_id' AND c."tipoOperacion" = 'RESTOCK'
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
      AND m."ubicacionHijaId" IS NOT NULL AND m."costoTotal"::numeric = m.cantidad::numeric * m."costoUnitario") AS coherente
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
      m."costoUnitario" >= 0 AND m."costoTotal"::numeric = m.cantidad::numeric * m."costoUnitario" AND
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
),
-- Merma se elimina físicamente. Un origen sin documento puede ser una
-- anulación válida si su espejo y cada línea compensatoria coinciden.
merma_docs AS (
  SELECT m."mermaId" AS merma_id, m."productoId", m."almacenId", m.cantidad, m."costoTotal",
    p.id IS NOT NULL AND a."almacenId" IS NOT NULL AS relacion_valida
  FROM public."Merma" m
  LEFT JOIN productos p ON p.id = m."productoId"
  LEFT JOIN public."Almacen" a ON a."almacenId" = m."almacenId" AND a."tenantId" = :'tenant_id'
  WHERE m."tenantId" = :'tenant_id'
),
merma_mov AS (
  SELECT m.*, starts_with(m.secuencia,'REV-') AS reverso,
    m.secuencia ~ '^(REV-)?SALIDA-[0-9]+-HOJA-[0-9]+$' AS traza,
    (p.id IS NOT NULL AND m."productoTenantId" = :'tenant_id' AND a."almacenId" IS NOT NULL
      AND m."tipoUbicacion" = 'almacen' AND (m."ubicacionHijaId" IS NULL OR u.id IS NOT NULL)
      AND (m.secuencia !~ '-HOJA-[0-9]+$' OR u.id IS NOT NULL)
      AND m."costoUnitario" >= 0 AND m."costoTotal"::numeric = m.cantidad::numeric * m."costoUnitario"
      AND ((m.secuencia ~ '^SALIDA-[0-9]+(-HOJA-[0-9]+)?$' AND m.cantidad < 0)
        OR (m.secuencia ~ '^REV-SALIDA-[0-9]+(-HOJA-[0-9]+)?$' AND m.cantidad > 0))) AS valida
  FROM public."StockMoveLine" m CROSS JOIN corte
  LEFT JOIN productos p ON p.id = m."productoId"
  LEFT JOIN public."Almacen" a ON a."almacenId" = m."ubicacionId" AND a."tenantId" = :'tenant_id'
  LEFT JOIN public."Ubicacion" u ON u.id = m."ubicacionHijaId" AND u."tenantId" = :'tenant_id'
    AND u."almacenId" = m."ubicacionId" AND u.tipo = 'HOJA'
    AND NOT EXISTS (SELECT 1 FROM public."Ubicacion" h WHERE h."tenantId" = :'tenant_id'
      AND h."almacenId" = u."almacenId" AND h."parentId" = u.id)
  WHERE m."tenantId" = :'tenant_id' AND m."tipoOrigen" = 'MERMA'
    AND m."createdAt" <= corte.ts AT TIME ZONE 'UTC'
),
merma_pares AS (
  SELECT o.id AS original_id, r.id AS reverso_id
  FROM merma_mov o JOIN merma_mov r ON r."origenId" = o."origenId"
    AND r.secuencia = 'REV-' || o.secuencia AND r."productoId" = o."productoId"
    AND r."tipoUbicacion" = o."tipoUbicacion" AND r."ubicacionId" = o."ubicacionId"
    AND r."ubicacionHijaId" IS NOT DISTINCT FROM o."ubicacionHijaId"
    AND r.cantidad::bigint = -o.cantidad::bigint AND r."costoUnitario" = o."costoUnitario"
  WHERE o.valida AND r.valida AND NOT o.reverso AND r.reverso
),
merma_balance AS (
  SELECT m."origenId" AS merma_id, bool_or(NOT m.valida) AS invalido, bool_or(NOT m.traza) AS sin_traza,
    bool_or(m.reverso AND r.reverso_id IS NULL) AS reverso_incompatible,
    count(*) FILTER (WHERE NOT m.reverso AND o.original_id IS NULL) AS activos,
    count(*) FILTER (WHERE NOT m.reverso AND o.original_id IS NULL AND
      (m."productoId" IS DISTINCT FROM d."productoId" OR m."ubicacionId" IS DISTINCT FROM d."almacenId")) AS activos_ajenos,
    coalesce(sum(-m.cantidad::bigint) FILTER (WHERE NOT m.reverso AND o.original_id IS NULL),0) AS unidades_activas,
    coalesce(sum(-m."costoTotal"::numeric) FILTER (WHERE NOT m.reverso AND o.original_id IS NULL),0) AS costo_activo,
    coalesce(sum(-m.cantidad::bigint) FILTER (WHERE NOT m.reverso),0) AS unidades_originales,
    coalesce(sum(-m."costoTotal"::numeric) FILTER (WHERE NOT m.reverso),0) AS costo_original
  FROM merma_mov m LEFT JOIN merma_docs d ON d.merma_id = m."origenId"
  LEFT JOIN merma_pares o ON o.original_id = m.id LEFT JOIN merma_pares r ON r.reverso_id = m.id
  GROUP BY m."origenId"
),
merma_espejos AS (
  SELECT a."origenMermaId" AS merma_id, count(*) AS total,
    count(*) FILTER (WHERE a.estado = 'APLICADO') AS activos,
    bool_or(p.id IS NULL OR w."almacenId" IS NULL OR a."tipoUbicacion" <> 'almacen'
      OR a.estado NOT IN ('APLICADO','ANULADO') OR a.diferencia >= 0 OR a."costoUnitario" < 0
      OR a."cantidadTeorica"::bigint + a.diferencia <> a."cantidadContada"
      OR a."costoTotal"::numeric <> a.diferencia::numeric * a."costoUnitario") AS invalido,
    bool_or(a.estado = 'APLICADO' AND (a."productoId" IS DISTINCT FROM d."productoId"
      OR a."ubicacionId" IS DISTINCT FROM d."almacenId")) AS activo_ajeno,
    coalesce(sum(-a.diferencia::bigint) FILTER (WHERE a.estado = 'APLICADO'),0) AS unidades_activas,
    coalesce(sum(-a."costoTotal"::numeric) FILTER (WHERE a.estado = 'APLICADO'),0) AS costo_activo,
    sum(-a.diferencia::bigint) AS unidades_originales, sum(-a."costoTotal"::numeric) AS costo_original
  FROM public."AjusteInventario" a CROSS JOIN corte
  LEFT JOIN merma_docs d ON d.merma_id = a."origenMermaId"
  LEFT JOIN productos p ON p.id = a."productoId"
  LEFT JOIN public."Almacen" w ON w."almacenId" = a."ubicacionId" AND w."tenantId" = :'tenant_id'
  WHERE a."tenantId" = :'tenant_id' AND a."origenMermaId" IS NOT NULL
    AND a."createdAt" <= corte.ts AT TIME ZONE 'UTC'
  GROUP BY a."origenMermaId"
),
merma_ids AS (
  SELECT merma_id FROM merma_docs UNION SELECT merma_id FROM merma_balance UNION SELECT merma_id FROM merma_espejos
),
merma_resumen AS (
  SELECT i.merma_id, d.merma_id IS NOT NULL AS documento_vigente,
    coalesce(b.unidades_activas,0) AS unidades_activas, coalesce(e.total,0) AS espejos,
    array_remove(ARRAY[
      CASE WHEN d.merma_id IS NOT NULL AND NOT d.relacion_valida THEN 'RELACION_INVALIDA' END,
      CASE WHEN b.sin_traza THEN 'TRAZA_NO_CERTIFICADA' END,
      CASE WHEN b.invalido THEN 'MOVIMIENTO_INVALIDO' END,
      CASE WHEN b.reverso_incompatible OR (d.merma_id IS NULL AND b.activos > 0) THEN 'REVERSO_NO_COINCIDE' END,
      CASE WHEN d.merma_id IS NOT NULL AND b.activos_ajenos > 0 THEN 'MOVIMIENTO_NO_VINCULADO' END,
      CASE WHEN coalesce(b.unidades_activas,0) <> coalesce(d.cantidad,0) THEN 'MOVIMIENTO_CANTIDAD_DISTINTA' END,
      CASE WHEN d.merma_id IS NOT NULL AND (d."costoTotal" IS NULL OR coalesce(b.costo_activo,0) <> d."costoTotal")
        THEN 'MOVIMIENTO_COSTO_NO_CERTIFICADO' END,
      CASE WHEN e.invalido OR e.activo_ajeno OR
        coalesce(e.activos,0) <> CASE WHEN d.merma_id IS NULL THEN 0 ELSE 1 END OR
        coalesce(e.unidades_activas,0) <> coalesce(d.cantidad,0) OR
        coalesce(e.costo_activo,0) <> coalesce(d."costoTotal",0) OR
        coalesce(e.unidades_originales,0) <> coalesce(b.unidades_originales,0) OR
        coalesce(e.costo_original,0) <> coalesce(b.costo_original,0) THEN 'ESPEJO_NO_COINCIDE' END,
      CASE WHEN d.merma_id IS NULL AND e.merma_id IS NULL THEN 'SIN_DOCUMENTO_NI_ESPEJO' END
    ], NULL) AS alertas
  FROM merma_ids i LEFT JOIN merma_docs d USING (merma_id)
  LEFT JOIN merma_balance b USING (merma_id) LEFT JOIN merma_espejos e USING (merma_id)
),
-- Ajustes manuales y conteos: no confundir un neto cero con una reversión probada.
hist_mov AS (
  SELECT m.*, starts_with(m.secuencia,'REV-') AS reverso,
    (p.id IS NOT NULL AND m."productoTenantId" = :'tenant_id' AND m.cantidad <> 0
      AND m."costoUnitario" >= 0 AND m."costoTotal"::numeric = m.cantidad::numeric * m."costoUnitario"
      AND ((m."tipoUbicacion" = 'almacen' AND w."almacenId" IS NOT NULL AND u.id IS NOT NULL)
        OR (m."tipoUbicacion" = 'punto_venta' AND pv."pvId" IS NOT NULL AND m."ubicacionHijaId" IS NULL))) AS valido
  FROM public."StockMoveLine" m CROSS JOIN corte
  LEFT JOIN productos p ON p.id = m."productoId"
  LEFT JOIN public."Almacen" w ON w."almacenId" = m."ubicacionId" AND w."tenantId" = :'tenant_id'
  LEFT JOIN public."PuntoDeVenta" pv ON pv."pvId" = m."ubicacionId" AND pv."tenantId" = :'tenant_id'
  LEFT JOIN public."Ubicacion" u ON u.id = m."ubicacionHijaId" AND u."tenantId" = :'tenant_id'
    AND u."almacenId" = m."ubicacionId" AND u.tipo = 'HOJA'
    AND NOT EXISTS (SELECT 1 FROM public."Ubicacion" h WHERE h."tenantId" = :'tenant_id'
      AND h."almacenId" = u."almacenId" AND h."parentId" = u.id)
  WHERE m."tenantId" = :'tenant_id' AND m."tipoOrigen" IN ('AJUSTE','CONTEO')
    AND m."createdAt" <= corte.ts AT TIME ZONE 'UTC'
),
ajustes_base AS (
  SELECT a.*, p.id IS NOT NULL AND
    ((a."tipoUbicacion" = 'almacen' AND w."almacenId" IS NOT NULL
       AND (a."ubicacionHijaId" IS NULL OR u.id IS NOT NULL))
      OR (a."tipoUbicacion" = 'punto_venta' AND pv."pvId" IS NOT NULL AND a."ubicacionHijaId" IS NULL)) AS relacion
  FROM public."AjusteInventario" a CROSS JOIN corte
  LEFT JOIN productos p ON p.id = a."productoId"
  LEFT JOIN public."Almacen" w ON w."almacenId" = a."ubicacionId" AND w."tenantId" = :'tenant_id'
  LEFT JOIN public."PuntoDeVenta" pv ON pv."pvId" = a."ubicacionId" AND pv."tenantId" = :'tenant_id'
  LEFT JOIN public."Ubicacion" u ON u.id = a."ubicacionHijaId" AND u."tenantId" = :'tenant_id'
    AND u."almacenId" = a."ubicacionId" AND u.tipo = 'HOJA'
  WHERE a."tenantId" = :'tenant_id' AND a."createdAt" <= corte.ts AT TIME ZONE 'UTC'
    AND a."origenMermaId" IS NULL AND a."origenValeId" IS NULL AND a."origenConteoId" IS NULL
),
ajuste_mov AS (
  SELECT m.*, m.secuencia ~ '^(REV-)?AJUSTE-0-HOJA-[0-9]+$' AS traza,
    (m.valido AND m."productoId" = a."productoId" AND m."tipoUbicacion" = a."tipoUbicacion"
      AND m."ubicacionId" = a."ubicacionId" AND m."costoUnitario" = a."costoUnitario"
      AND (a."ubicacionHijaId" IS NULL OR m."ubicacionHijaId" = a."ubicacionHijaId")
      AND sign(m.cantidad) = CASE WHEN m.reverso THEN -sign(a.diferencia) ELSE sign(a.diferencia) END) AS coincide
  FROM hist_mov m JOIN ajustes_base a ON a.id = m."origenId" WHERE m."tipoOrigen" = 'AJUSTE'
),
ajuste_pares AS (
  SELECT o.id AS original_id, r.id AS reverso_id FROM ajuste_mov o JOIN ajuste_mov r
    ON r."origenId" = o."origenId" AND r.secuencia = 'REV-' || o.secuencia
    AND r."productoId" = o."productoId" AND r."tipoUbicacion" = o."tipoUbicacion"
    AND r."ubicacionId" = o."ubicacionId" AND r."ubicacionHijaId" IS NOT DISTINCT FROM o."ubicacionHijaId"
    AND r.cantidad::bigint = -o.cantidad::bigint AND r."costoUnitario" = o."costoUnitario"
  WHERE NOT o.reverso AND r.reverso AND o.coincide AND r.coincide AND o.traza AND r.traza
),
ajuste_balance AS (
  SELECT m."origenId" AS ajuste_id, bool_or(NOT m.traza) AS legacy,
    bool_or(NOT coalesce(m.coincide,false)) AS invalido,
    count(*) FILTER (WHERE NOT m.reverso AND o.original_id IS NULL) AS sin_reversar,
    count(*) FILTER (WHERE m.reverso) AS reversos,
    bool_or(m.reverso AND r.reverso_id IS NULL) AS reverso_invalido,
    coalesce(sum(m.cantidad::bigint) FILTER (WHERE NOT m.reverso),0) AS original
  FROM ajuste_mov m LEFT JOIN ajuste_pares o ON o.original_id = m.id
  LEFT JOIN ajuste_pares r ON r.reverso_id = m.id GROUP BY m."origenId"
),
ajuste_resumen AS (
  SELECT a.id AS ajuste_id, a.estado, a.diferencia, coalesce(b.original,0) AS unidades_originales,
    array_remove(ARRAY[
      CASE WHEN NOT a.relacion THEN 'RELACION_INVALIDA' END,
      CASE WHEN a.estado NOT IN ('APLICADO','ANULADO') OR a.diferencia = 0
        OR a."cantidadTeorica"::bigint + a.diferencia <> a."cantidadContada"
        OR a."costoUnitario" < 0 OR a."costoTotal"::numeric <> a.diferencia::numeric * a."costoUnitario"
        THEN 'DOCUMENTO_INVALIDO' END,
      CASE WHEN b.legacy THEN 'TRAZA_NO_CERTIFICADA' END,
      CASE WHEN b.invalido THEN 'MOVIMIENTO_INVALIDO' END,
      CASE WHEN coalesce(b.original,0) <> a.diferencia THEN 'MOVIMIENTO_CANTIDAD_DISTINTA' END,
      CASE WHEN b.reverso_invalido OR (a.estado = 'ANULADO' AND (b.sin_reversar > 0 OR b.ajuste_id IS NULL))
        OR (a.estado = 'APLICADO' AND b.reversos > 0) THEN 'REVERSO_NO_COINCIDE' END
    ], NULL) AS alertas
  FROM ajustes_base a LEFT JOIN ajuste_balance b ON b.ajuste_id = a.id
),
conteos_base AS (
  SELECT c.*, ((c."tipoUbicacion" = 'almacen' AND w."almacenId" IS NOT NULL
      AND (c."ubicacionHijaId" IS NULL OR u.id IS NOT NULL))
    OR (c."tipoUbicacion" = 'punto_venta' AND pv."pvId" IS NOT NULL AND c."ubicacionHijaId" IS NULL)) AS relacion
  FROM public."ConteoInventario" c CROSS JOIN corte
  LEFT JOIN public."Almacen" w ON w."almacenId" = c."ubicacionId" AND w."tenantId" = :'tenant_id'
  LEFT JOIN public."PuntoDeVenta" pv ON pv."pvId" = c."ubicacionId" AND pv."tenantId" = :'tenant_id'
  LEFT JOIN public."Ubicacion" u ON u.id = c."ubicacionHijaId" AND u."tenantId" = :'tenant_id'
    AND u."almacenId" = c."ubicacionId" AND u.tipo = 'HOJA'
  WHERE c."tenantId" = :'tenant_id' AND c."createdAt" <= corte.ts AT TIME ZONE 'UTC'
),
conteo_lineas AS (
  SELECT l.id, l."conteoId", l."productoId", l."ajusteId", c.estado,
    l."tenantId" = :'tenant_id' AND p.id IS NOT NULL AS relacion,
    (c.estado IN ('CONTEO_1','CONTEO_2','AJUSTADO') AND l.conteo1 IS NULL
      OR c.estado IN ('CONTEO_2','AJUSTADO') AND l.conteo2 IS NULL
      OR c.estado = 'AJUSTADO' AND l."contadoFinal" IS NULL) AS incompleta,
    (c.estado IN ('CONTEO_1','CONTEO_2','AJUSTADO') AND u1."userId" IS NULL
      OR c.estado IN ('CONTEO_2','AJUSTADO') AND (u2."userId" IS NULL OR l."usuario1Id" = l."usuario2Id")) AS autores,
    CASE WHEN c.estado = 'AJUSTADO' THEN l."contadoFinal"::bigint - l.teorico ELSE 0 END AS esperado,
    a."costoUnitario" AS costo,
    CASE WHEN c.estado = 'AJUSTADO' AND l."contadoFinal" <> l.teorico THEN
      a.id IS NULL OR a.estado <> 'APLICADO' OR a."origenConteoId" IS DISTINCT FROM c.id
      OR a."origenMermaId" IS NOT NULL OR a."origenValeId" IS NOT NULL
      OR a."productoId" <> l."productoId" OR a."tipoUbicacion" <> c."tipoUbicacion" OR a."ubicacionId" <> c."ubicacionId"
      OR a."ubicacionHijaId" IS DISTINCT FROM c."ubicacionHijaId" OR a."cantidadTeorica" <> l.teorico
      OR a."cantidadContada" <> l."contadoFinal" OR a.diferencia::bigint <> l."contadoFinal"::bigint-l.teorico
      OR a."costoTotal"::numeric <> a.diferencia::numeric*a."costoUnitario" OR a."costoUnitario" < 0
      ELSE l."ajusteId" IS NOT NULL END AS espejo_invalido
  FROM conteos_base c JOIN public."ConteoLinea" l ON l."conteoId" = c.id
  LEFT JOIN productos p ON p.id = l."productoId"
  LEFT JOIN public."AjusteInventario" a ON a.id = l."ajusteId" AND a."tenantId" = :'tenant_id'
  LEFT JOIN public."User" u1 ON u1."userId" = l."usuario1Id"
  LEFT JOIN public."User" u2 ON u2."userId" = l."usuario2Id"
),
conteo_mov AS (
  SELECT m.*, l.id AS linea_id, m.secuencia <> 'CONTEO-' || l.id AS traza,
    (m.valido AND NOT m.reverso AND l.estado = 'AJUSTADO' AND m."tipoUbicacion" = c."tipoUbicacion"
      AND m."ubicacionId" = c."ubicacionId" AND (c."ubicacionHijaId" IS NULL OR m."ubicacionHijaId" = c."ubicacionHijaId")
      AND m."costoUnitario" = l.costo AND sign(m.cantidad) = sign(l.esperado)) AS coincide
  FROM hist_mov m JOIN conteos_base c ON c.id = m."origenId"
  LEFT JOIN conteo_lineas l ON l."conteoId" = c.id AND l."productoId" = m."productoId"
    AND (m.secuencia = 'CONTEO-' || l.id OR
      (starts_with(m.secuencia, 'CONTEO-' || l.id || '-HOJA-')
        AND substring(m.secuencia FROM length('CONTEO-' || l.id || '-HOJA-')+1) ~ '^[0-9]+$'))
  WHERE m."tipoOrigen" = 'CONTEO'
),
conteo_balance AS (
  SELECT l.id, coalesce(sum(m.cantidad::bigint),0) AS cantidad,
    bool_or(NOT coalesce(m.coincide,false)) FILTER (WHERE m.id IS NOT NULL) AS invalido,
    bool_or(NOT m.traza) AS legacy
  FROM conteo_lineas l LEFT JOIN conteo_mov m ON m.linea_id = l.id GROUP BY l.id
),
conteo_alertas AS (
  SELECT l."conteoId", bool_or(NOT l.relacion) AS relacion_invalida, bool_or(l.incompleta) AS incompleta,
    bool_or(l.autores) AS autores, bool_or(l.espejo_invalido) AS espejo_invalido,
    bool_or(b.cantidad <> l.esperado) AS cantidad_distinta, bool_or(b.invalido) AS invalido, bool_or(b.legacy) AS legacy
  FROM conteo_lineas l JOIN conteo_balance b ON b.id = l.id GROUP BY l."conteoId"
),
conteo_resumen AS (
  SELECT c.id AS conteo_id, c.estado,
    array_remove(ARRAY[
      CASE WHEN NOT c.relacion OR a.relacion_invalida THEN 'RELACION_INVALIDA' END,
      CASE WHEN a.incompleta THEN 'CAPTURA_INCOMPLETA' END,
      CASE WHEN a.autores THEN 'AUTORES_NO_CERTIFICADOS' END,
      CASE WHEN a.espejo_invalido OR EXISTS (SELECT 1 FROM public."AjusteInventario" e
        WHERE e."tenantId" = :'tenant_id' AND e."origenConteoId" = c.id
          AND NOT EXISTS (SELECT 1 FROM conteo_lineas l WHERE l."conteoId" = c.id AND l."ajusteId" = e.id))
        THEN 'ESPEJO_NO_COINCIDE' END,
      CASE WHEN a.legacy THEN 'TRAZA_NO_CERTIFICADA' END,
      CASE WHEN a.invalido THEN 'MOVIMIENTO_INVALIDO' END,
      CASE WHEN a.cantidad_distinta THEN 'MOVIMIENTO_CANTIDAD_DISTINTA' END,
      CASE WHEN EXISTS (SELECT 1 FROM conteo_mov m WHERE m."origenId" = c.id AND m.linea_id IS NULL)
        THEN 'MOVIMIENTO_NO_VINCULADO' END,
      CASE WHEN c.estado NOT IN ('BORRADOR','CONTEO_1','CONTEO_2','AJUSTADO','CANCELADO') THEN 'ESTADO_NO_RECONOCIDO' END
    ], NULL) AS alertas
  FROM conteos_base c LEFT JOIN conteo_alertas a ON a."conteoId" = c.id
),
ventas_resumen AS (
  SELECT v."ventaId" AS venta_id, v.estado, v.cantidad AS cantidad_cabecera, i.lineas, i.cantidad_items,
    i.cantidad_devuelta, i.asignada, array_remove(ARRAY[
      CASE WHEN v.cantidad > 0 AND i.lineas = 0 THEN 'VENTA_SIN_DETALLE' END,
      CASE WHEN i.lineas > 0 AND v.cantidad <> i.cantidad_items THEN 'CABECERA_DETALLE_DISTINTOS' END,
      CASE WHEN i.referencia_invalida THEN 'PRODUCTO_NO_VINCULADO' END,
      CASE WHEN v.estado IN ('ENTREGADA','FACTURADA') AND i.fifo_invalido THEN 'COBERTURA_FIFO_INCOMPLETA' END
    ], NULL) AS alertas
  FROM public."Venta" v
  LEFT JOIN LATERAL (
    SELECT count(*) AS lineas, coalesce(sum(vi.cantidad),0) AS cantidad_items, coalesce(sum(d.cantidad),0) AS cantidad_devuelta,
      coalesce(sum(a.cantidad),0) AS asignada, bool_or(p.id IS NULL) AS referencia_invalida,
      bool_or(vi.cantidad - d.cantidad <> a.cantidad OR d.cantidad > vi.cantidad) AS fifo_invalido
    FROM public.venta_items vi
    LEFT JOIN public."Producto" p ON p.id = vi."productoId" AND p."tenantId" = v."tenantId"
    LEFT JOIN LATERAL (SELECT coalesce(sum(di.cantidad),0) AS cantidad FROM public.devoluciones_venta_items di
      JOIN public.devoluciones_venta dv ON dv."devolucionId" = di."devolucionId" AND dv."tenantId" = v."tenantId"
        AND dv."ventaId" = v."ventaId" AND dv.estado = 'REGISTRADA'
      WHERE di."ventaItemId" = vi.id) d ON true
    LEFT JOIN LATERAL (SELECT coalesce(sum(pa.cantidad),0) AS cantidad FROM public.purchase_allocations pa
      WHERE pa."tenantId" = v."tenantId" AND pa."ventaItemId" = vi.id) a ON true
    WHERE vi."ventaId" = v."ventaId"
  ) i ON true
  WHERE v."tenantId" = :'tenant_id' AND v."deletedAt" IS NULL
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
  'totalMermasAuditadas', (SELECT count(*) FROM merma_resumen),
  'mermasConAlertas', (SELECT count(*) FROM merma_resumen WHERE cardinality(alertas) > 0),
  'mermas', coalesce((SELECT json_agg(m ORDER BY cardinality(m.alertas) DESC, m.merma_id)
    FROM (SELECT * FROM merma_resumen ORDER BY cardinality(alertas) DESC, merma_id LIMIT 500) m), '[]'::json),
  'totalAjustesManuales', (SELECT count(*) FROM ajuste_resumen),
  'ajustesManualesConAlertas', (SELECT count(*) FROM ajuste_resumen WHERE cardinality(alertas) > 0),
  'ajustesManuales', coalesce((SELECT json_agg(a ORDER BY cardinality(a.alertas) DESC, a.ajuste_id)
    FROM (SELECT * FROM ajuste_resumen ORDER BY cardinality(alertas) DESC, ajuste_id LIMIT 500) a), '[]'::json),
  'movimientosAjusteSinDocumento', (SELECT count(*) FROM hist_mov m WHERE m."tipoOrigen" = 'AJUSTE'
    AND NOT EXISTS (SELECT 1 FROM public."AjusteInventario" a WHERE a.id = m."origenId" AND a."tenantId" = :'tenant_id')),
  'totalConteos', (SELECT count(*) FROM conteo_resumen),
  'conteosConAlertas', (SELECT count(*) FROM conteo_resumen WHERE cardinality(alertas) > 0),
  'conteos', coalesce((SELECT json_agg(c ORDER BY cardinality(c.alertas) DESC, c.conteo_id)
    FROM (SELECT * FROM conteo_resumen ORDER BY cardinality(alertas) DESC, conteo_id LIMIT 500) c), '[]'::json),
  'movimientosConteoSinDocumento', (SELECT count(*) FROM hist_mov m WHERE m."tipoOrigen" = 'CONTEO'
    AND NOT EXISTS (SELECT 1 FROM conteos_base c WHERE c.id = m."origenId")),
  'totalVentasAuditadas', (SELECT count(*) FROM ventas_resumen),
  'ventasSinDetalle', (SELECT count(*) FROM ventas_resumen WHERE 'VENTA_SIN_DETALLE' = ANY(alertas)),
  'ventasConAlertas', (SELECT count(*) FROM ventas_resumen WHERE cardinality(alertas) > 0),
  'ventas', coalesce((SELECT json_agg(v ORDER BY cardinality(v.alertas) DESC, v.venta_id)
    FROM (SELECT * FROM ventas_resumen ORDER BY cardinality(alertas) DESC, venta_id LIMIT 500) v), '[]'::json),
  'totalReposiciones', (SELECT count(*) FROM reposiciones),
  'reposicionesActivasSinLote', (SELECT count(*) FROM reposiciones WHERE activa AND lote_id IS NULL),
  'reposicionesConAlertas', (SELECT count(*) FROM reposiciones WHERE cardinality(alertas) > 0),
  'reposiciones', coalesce((SELECT json_agg(r ORDER BY cardinality(r.alertas) DESC, r.compra_id)
    FROM (SELECT * FROM reposiciones ORDER BY cardinality(alertas) DESC, compra_id LIMIT 500) r), '[]'::json),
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
