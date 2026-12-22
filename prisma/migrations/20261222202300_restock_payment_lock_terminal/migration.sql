BEGIN;
-- Bloquear también la compra aún pendiente: comprobar solo ANULADA antes de
-- bloquear permitiría a una liquidación comenzar justo antes del commit de anulación.
CREATE OR REPLACE FUNCTION prevent_cancelled_restock_payment() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE gasto_id TEXT; estado_compra TEXT;
BEGIN
  IF TG_TABLE_NAME = 'ReconciliacionGasto' THEN
    gasto_id := COALESCE(NEW."gastoCompraId", CASE WHEN NEW."tipoGasto" = 'compra' THEN NEW."referenciaId" END);
  END IF;
  FOR estado_compra IN SELECT c.estado FROM "CompraProducto" c
    WHERE c."tenantId" = NEW."tenantId" AND c."tipoOperacion" = 'RESTOCK'
      AND (c."cuentaPorPagarId" = NEW."cuentaPorPagarId" OR c."gastoCompraId" = gasto_id)
    ORDER BY c."compraProductoId" FOR SHARE LOOP
    IF estado_compra = 'ANULADA' THEN
      RAISE EXCEPTION 'No se puede liquidar una reposición anulada' USING ERRCODE = '23514';
    END IF;
  END LOOP;
  RETURN NEW;
END;
$$;
COMMIT;
