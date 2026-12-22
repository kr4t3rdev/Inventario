BEGIN;

-- Evidencia prospectiva: nunca reconstruir precios o procedencia históricos.
ALTER TABLE "Lote" ADD COLUMN "restockReversalSnapshot" JSONB,
  ADD CONSTRAINT lote_restock_reversal_snapshot_check CHECK (
    "restockReversalSnapshot" IS NULL OR (
      "restockId" IS NOT NULL AND jsonb_typeof("restockReversalSnapshot") = 'object'
      AND ("restockReversalSnapshot"->'version' = '1'::jsonb) IS TRUE
    )
  );

CREATE FUNCTION protect_restock_reversal_snapshot() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."restockReversalSnapshot" IS DISTINCT FROM OLD."restockReversalSnapshot" THEN
    RAISE EXCEPTION 'Evidencia de reversión RESTOCK inmutable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER lote_restock_reversal_snapshot_guard
  BEFORE UPDATE OF "restockReversalSnapshot" ON "Lote"
  FOR EACH ROW EXECUTE FUNCTION protect_restock_reversal_snapshot();

COMMIT;
