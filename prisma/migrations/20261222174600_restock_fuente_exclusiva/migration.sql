BEGIN;

-- El enlace compuesto asegura identidad; estas comprobaciones impiden mezcla de fuentes.
CREATE FUNCTION enforce_restock_purchase_kind() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE kind TEXT;
BEGIN
  IF NEW."restockId" IS NOT NULL THEN
    SELECT "tipoOperacion" INTO kind FROM "CompraProducto"
      WHERE "tenantId" = NEW."tenantId" AND "compraProductoId" = NEW."restockId" FOR SHARE;
    IF FOUND AND kind <> 'RESTOCK' THEN
      RAISE EXCEPTION 'La compra vinculada no es RESTOCK' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER lote_restock_purchase_kind_guard
  BEFORE INSERT ON "Lote" FOR EACH ROW EXECUTE FUNCTION enforce_restock_purchase_kind();

CREATE FUNCTION prevent_restock_purchase_reclassification() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."tipoOperacion" IS DISTINCT FROM OLD."tipoOperacion" AND EXISTS (
    SELECT 1 FROM "Lote" WHERE "tenantId" = OLD."tenantId" AND "restockId" = OLD."compraProductoId"
  ) THEN
    RAISE EXCEPTION 'No se puede reclasificar una compra con lote RESTOCK' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER compra_restock_kind_guard
  BEFORE UPDATE OF "tipoOperacion" ON "CompraProducto"
  FOR EACH ROW EXECUTE FUNCTION prevent_restock_purchase_reclassification();

CREATE FUNCTION prevent_restock_initial_source() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM "Lote" WHERE "tenantId" = NEW."tenantId" AND id = NEW."loteId" AND "restockId" IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'Lote RESTOCK no es fuente de apertura' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER inventario_inicial_restock_guard
  BEFORE INSERT OR UPDATE OF "tenantId","loteId" ON inventario_inicial_fuentes
  FOR EACH ROW EXECUTE FUNCTION prevent_restock_initial_source();

COMMIT;
