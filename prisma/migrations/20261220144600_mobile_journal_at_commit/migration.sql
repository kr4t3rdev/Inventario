BEGIN;

CREATE OR REPLACE FUNCTION "record_mobile_product_sync_change"(
    "p_tenantId" TEXT,
    "p_productId" TEXT,
    "p_operation" TEXT
) RETURNS VOID
LANGUAGE plpgsql
AS $$
DECLARE
    next_sequence BIGINT;
BEGIN
    INSERT INTO "MobileProductSyncCursor" ("tenantId", "lastSequence")
    SELECT "p_tenantId", 1
    WHERE EXISTS (SELECT 1 FROM "tenants" WHERE "tenantId" = "p_tenantId")
    ON CONFLICT ("tenantId")
    DO UPDATE SET "lastSequence" = "MobileProductSyncCursor"."lastSequence" + 1
    RETURNING "lastSequence" INTO next_sequence;

    -- A tenant deleted in this transaction has no remaining feed.
    IF NOT FOUND THEN
        RETURN;
    END IF;

    INSERT INTO "MobileProductSyncChange" ("tenantId", "sequence", "productId", "operation")
    VALUES ("p_tenantId", next_sequence, "p_productId", "p_operation");
END;
$$;

-- Allocate tenant-local sequence numbers after the transaction's stock writes.
-- Keep the sequence allocation and journal entries in the SAME transaction.
DROP TRIGGER "Producto_mobile_product_sync_journal" ON "Producto";
CREATE CONSTRAINT TRIGGER "Producto_mobile_product_sync_journal"
AFTER INSERT OR UPDATE OR DELETE ON "Producto"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION "journal_mobile_product_change"();

DROP TRIGGER "StockUbicacion_mobile_product_sync_journal" ON "StockUbicacion";
CREATE CONSTRAINT TRIGGER "StockUbicacion_mobile_product_sync_journal"
AFTER INSERT OR UPDATE OR DELETE ON "StockUbicacion"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION "journal_mobile_stock_change"();

COMMIT;
