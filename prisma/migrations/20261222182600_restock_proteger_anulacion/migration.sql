BEGIN;

-- CompraProducto RESTOCK no tiene aún un circuito de reversión física y contable.
-- No convertir un borrado lógico ni un cambio de estado en una anulación ficticia.
-- No modifica filas históricas y permite los cambios de estado por pagos ordinarios.
CREATE FUNCTION prevent_unreversed_restock_void() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD."tipoOperacion" = 'RESTOCK' AND (
    NEW."tipoOperacion" IS DISTINCT FROM OLD."tipoOperacion"
    OR (NEW.estado = 'ANULADA' AND OLD.estado IS DISTINCT FROM NEW.estado)
    OR (NEW."deletedAt" IS NOT NULL AND NEW."deletedAt" IS DISTINCT FROM OLD."deletedAt")
  ) THEN
    RAISE EXCEPTION 'RESTOCK requiere reversión física y contable explícita'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER compra_restock_void_guard
  BEFORE UPDATE OF estado,"deletedAt","tipoOperacion" ON "CompraProducto"
  FOR EACH ROW EXECUTE FUNCTION prevent_unreversed_restock_void();

COMMIT;
