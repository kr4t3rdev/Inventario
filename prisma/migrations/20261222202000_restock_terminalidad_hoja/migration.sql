BEGIN;

-- Complementa la barrera anterior: el saldo de la hoja original debe haber bajado
-- exactamente, aunque un escritor defectuoso haya compensado otra hoja del padre.
CREATE FUNCTION verify_restock_void_leaf() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD."tipoOperacion" = 'RESTOCK' AND OLD.estado <> 'ANULADA' AND NEW.estado = 'ANULADA'
    AND NOT EXISTS (
      SELECT 1 FROM "Lote" l
      JOIN "StockUbicacionDetalle" d ON d."tenantId" = l."tenantId" AND d."productoId" = l."productoId"
        AND d.id = l."restockReversalSnapshot"->'hoja'->>'id'
        AND d."ubicacionHijaId" = l."restockReversalSnapshot"->>'ubicacionHijaId'
        AND d."almacenId" = l."restockReversalSnapshot"->>'ubicacionId'
      JOIN "StockUbicacion" s ON s."tenantId" = d."tenantId" AND s."productoId" = d."productoId"
        AND s."ubicacionId" = d."almacenId" AND s."tipoUbicacion" = 'almacen'
      WHERE l."restockId" = OLD."compraProductoId" AND l."tenantId" = OLD."tenantId"
        AND d.cantidad = (l."restockReversalSnapshot"->'hoja'->>'cantidad')::int - OLD.cantidad
        AND d."cantidadDisponible" = d.cantidad AND d."cantidadReservada" = 0
        AND s.cantidad = (SELECT sum(h.cantidad) FROM "StockUbicacionDetalle" h
          WHERE h."tenantId" = s."tenantId" AND h."productoId" = s."productoId" AND h."almacenId" = s."ubicacionId")
    ) THEN
    RAISE EXCEPTION 'La anulación RESTOCK requiere compensación exacta de su hoja original' USING ERRCODE = '23514';
  END IF;
  IF OLD."tipoOperacion" = 'RESTOCK' AND OLD.estado = 'ANULADA' AND NEW IS DISTINCT FROM OLD THEN
    RAISE EXCEPTION 'Compra RESTOCK anulada es terminal' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER restock_terminal_leaf_guard BEFORE UPDATE ON "CompraProducto"
  FOR EACH ROW EXECUTE FUNCTION verify_restock_void_leaf();

-- Las filas financieras y el lote quedan preservados, no reactivables después del cierre.
CREATE FUNCTION protect_cancelled_restock_dependents() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE key_id TEXT;
BEGIN
  CASE TG_TABLE_NAME
    WHEN 'Lote' THEN key_id := OLD."restockId";
    WHEN 'GastoCompra' THEN
      SELECT c."compraProductoId" INTO key_id FROM "CompraProducto" c WHERE c."tenantId" = OLD."tenantId"
        AND c."gastoCompraId" = OLD."gastoCompraId";
    WHEN 'CuentaPorPagar' THEN
      SELECT c."compraProductoId" INTO key_id FROM "CompraProducto" c WHERE c."tenantId" = OLD."tenantId"
        AND c."cuentaPorPagarId" = OLD."cuentaPorPagarId";
  END CASE;
  IF EXISTS (SELECT 1 FROM "CompraProducto" c WHERE c."tenantId" = OLD."tenantId" AND c."compraProductoId" = key_id
    AND c."tipoOperacion" = 'RESTOCK' AND c.estado = 'ANULADA' FOR SHARE) THEN
    RAISE EXCEPTION 'No se puede modificar la evidencia de una reposición anulada' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER restock_terminal_lote BEFORE UPDATE OR DELETE ON "Lote" FOR EACH ROW EXECUTE FUNCTION protect_cancelled_restock_dependents();
CREATE TRIGGER restock_terminal_gasto BEFORE UPDATE OR DELETE ON "GastoCompra" FOR EACH ROW EXECUTE FUNCTION protect_cancelled_restock_dependents();
CREATE TRIGGER restock_terminal_deuda BEFORE UPDATE OR DELETE ON "CuentaPorPagar" FOR EACH ROW EXECUTE FUNCTION protect_cancelled_restock_dependents();

-- También evita liquidaciones directas tardías; los FK ordinarios no verifican deletedAt.
CREATE FUNCTION prevent_cancelled_restock_payment() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE gasto_id TEXT;
BEGIN
  IF TG_TABLE_NAME = 'ReconciliacionGasto' THEN
    gasto_id := COALESCE(NEW."gastoCompraId", CASE WHEN NEW."tipoGasto" = 'compra' THEN NEW."referenciaId" END);
  END IF;
  IF EXISTS (SELECT 1 FROM "CompraProducto" c WHERE c."tenantId" = NEW."tenantId" AND c."tipoOperacion" = 'RESTOCK'
    AND c.estado = 'ANULADA' AND (c."cuentaPorPagarId" = NEW."cuentaPorPagarId" OR c."gastoCompraId" = gasto_id) FOR SHARE) THEN
    RAISE EXCEPTION 'No se puede liquidar una reposición anulada' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER restock_terminal_pago BEFORE INSERT OR UPDATE ON "PagoCuentaPorPagar" FOR EACH ROW EXECUTE FUNCTION prevent_cancelled_restock_payment();
CREATE TRIGGER restock_terminal_conciliacion BEFORE INSERT OR UPDATE ON "ReconciliacionGasto" FOR EACH ROW EXECUTE FUNCTION prevent_cancelled_restock_payment();
COMMIT;
