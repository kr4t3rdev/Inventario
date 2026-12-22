BEGIN;
-- CPP es una proyección operativa a escala 4; fuentes y documentos monetarios son DECIMAL exacto.
ALTER TABLE "Producto" ALTER COLUMN "precioCosto" TYPE DOUBLE PRECISION;
ALTER TABLE "ProductoCostHistory"
  ALTER COLUMN "oldPrecioCosto" TYPE DOUBLE PRECISION,
  ALTER COLUMN "newPrecioCosto" TYPE DOUBLE PRECISION;
ALTER TABLE "GastoCompra"
  ALTER COLUMN "precioUnitario" TYPE DECIMAL(20,4),
  ALTER COLUMN "total" TYPE DECIMAL(20,4);
ALTER TABLE "CompraProducto"
  ALTER COLUMN "precioUnitario" TYPE DECIMAL(20,4),
  ALTER COLUMN "total" TYPE DECIMAL(20,4);
CREATE OR REPLACE FUNCTION prevent_unreversed_restock_void() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD."tipoOperacion" <> 'RESTOCK' THEN RETURN NEW; END IF;
  IF NEW."tipoOperacion" IS DISTINCT FROM OLD."tipoOperacion"
     OR NEW."deletedAt" IS DISTINCT FROM OLD."deletedAt"
     OR (OLD.estado = 'ANULADA' AND NEW.estado IS DISTINCT FROM OLD.estado) THEN
    RAISE EXCEPTION 'RESTOCK no se puede reclasificar, borrar ni reabrir' USING ERRCODE = '23514';
  END IF;

  IF NEW.estado = 'ANULADA' AND OLD.estado IS DISTINCT FROM NEW.estado THEN
    IF OLD.estado <> 'PENDIENTE' OR OLD."formaPago" <> 'PAGO_PARCIAL'
      OR ROW(NEW."tenantId",NEW."productoId",NEW.cantidad,NEW."precioUnitario",NEW.total,NEW."formaPago",NEW."gastoCompraId",NEW."cuentaPorPagarId")
        IS DISTINCT FROM ROW(OLD."tenantId",OLD."productoId",OLD.cantidad,OLD."precioUnitario",OLD.total,OLD."formaPago",OLD."gastoCompraId",OLD."cuentaPorPagarId")
      OR NOT EXISTS (
        SELECT 1
        FROM "Lote" l
        JOIN "Producto" p ON p."tenantId" = l."tenantId" AND p.id = l."productoId"
        JOIN "GastoCompra" g ON g."tenantId" = l."tenantId" AND g."gastoCompraId" = OLD."gastoCompraId" AND g."productoId" = p.id
        JOIN "CuentaPorPagar" d ON d."tenantId" = l."tenantId" AND d."cuentaPorPagarId" = OLD."cuentaPorPagarId" AND d."gastoCompraId" = g."gastoCompraId"
        JOIN "StockMoveLine" m ON m."tenantId" = l."tenantId" AND m.id = l."restockReversalSnapshot"->>'movimientoId'
        JOIN "StockMoveLine" r ON r."tenantId" = m."tenantId" AND r."productoId" = m."productoId" AND r."origenId" = m."origenId"
          AND r."tipoOrigen" = m."tipoOrigen" AND r."tipoUbicacion" = m."tipoUbicacion" AND r."ubicacionId" = m."ubicacionId"
          AND r."ubicacionHijaId" = m."ubicacionHijaId" AND r.secuencia = 'REV-' || m.secuencia
        JOIN auditoria_movimientos_inventario ar ON ar."movimientoId" = r.id AND ar."tenantId" = r."tenantId"
          AND ar.transaccion = pg_current_xact_id()::text
        JOIN "StockUbicacion" s ON s."tenantId" = p."tenantId" AND s."productoId" = p.id
          AND s."tipoUbicacion" = m."tipoUbicacion" AND s."ubicacionId" = m."ubicacionId"
        JOIN auditoria_escrituras_inventario ae ON ae."tenantId" = s."tenantId" AND ae."stockId" = s.id
          AND ae.transaccion = ar.transaccion AND ae."cantidadAntes" - ae."cantidadDespues" = OLD.cantidad
          AND ae."cantidadDespues" = s.cantidad
        WHERE l."tenantId" = OLD."tenantId" AND l."restockId" = OLD."compraProductoId" AND l."productoId" = OLD."productoId"
          AND l."cantidadInicial" = OLD.cantidad AND l."cantidadDisponible" = 0
          AND m."productoId" = p.id AND m."tipoOrigen" = 'COMPRA' AND m."origenId" = g."gastoCompraId" AND m.cantidad = OLD.cantidad
          AND m."ubicacionHijaId" = l."restockReversalSnapshot"->>'ubicacionHijaId'
          AND r.cantidad = -m.cantidad AND r."costoUnitario" = m."costoUnitario" AND r."costoTotal" = -m."costoTotal"
          AND p.stock = (CASE WHEN l."restockReversalSnapshot"->'before' = 'null'::jsonb THEN 0 ELSE (l."restockReversalSnapshot"->'before'->>'stock')::int END)
          AND p."precioCosto" = COALESCE((l."restockReversalSnapshot"->'before'->>'precioCosto')::double precision, (l."restockReversalSnapshot"->'after'->>'precioCosto')::double precision)
          AND p."precioVenta" = COALESCE((l."restockReversalSnapshot"->'before'->>'precioVenta')::int, (l."restockReversalSnapshot"->'after'->>'precioVenta')::int)
          AND g."deletedAt" IS NOT NULL AND d."deletedAt" = g."deletedAt"
          AND d.estado = 'PENDIENTE' AND d."montoPagado" = 0 AND d."montoPagadoFuncional" = 0 AND d."saldoPendiente" = d."montoDeuda"
          AND NOT EXISTS (SELECT 1 FROM purchase_allocations a WHERE a."loteId" = l.id)
          AND NOT EXISTS (SELECT 1 FROM "PagoCuentaPorPagar" a WHERE a."cuentaPorPagarId" = d."cuentaPorPagarId")
          AND NOT EXISTS (SELECT 1 FROM "ReconciliacionGasto" a WHERE a."gastoCompraId" = g."gastoCompraId" OR a."cuentaPorPagarId" = d."cuentaPorPagarId")
      ) THEN
      RAISE EXCEPTION 'RESTOCK requiere reversión física y contable explícita en la misma transacción' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

COMMIT;
