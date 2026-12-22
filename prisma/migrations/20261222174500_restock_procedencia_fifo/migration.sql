BEGIN;

-- Extensión aditiva: no se infiere ninguna fuente para lotes o compras históricos.
CREATE UNIQUE INDEX "CompraProducto_tenantId_compraProductoId_productoId_key"
  ON "CompraProducto" ("tenantId", "compraProductoId", "productoId");
ALTER TABLE "Lote"
  ADD COLUMN "restockId" TEXT,
  ADD COLUMN "monedaRestock" TEXT,
  ADD COLUMN "costoRestock" DECIMAL(20,4),
  ADD CONSTRAINT "lote_restock_check" CHECK (
    num_nonnulls("restockId","monedaRestock","costoRestock") = 0 OR
    (num_nonnulls("restockId","monedaRestock","costoRestock") = 3
      AND "compraItemId" IS NULL AND "recepcionItemId" IS NULL
      AND "fechaVencimiento" IS NULL AND "monedaRestock" ~ '^[A-Z]{3,8}$'
      AND "costoRestock" >= 0 AND "cantidadInicial" > 0
      AND "cantidadDisponible" BETWEEN 0 AND "cantidadInicial")),
  ADD CONSTRAINT "Lote_restock_compra_fkey" FOREIGN KEY ("tenantId","restockId","productoId")
    REFERENCES "CompraProducto" ("tenantId","compraProductoId","productoId")
    ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE UNIQUE INDEX "Lote_restockId_key" ON "Lote" ("restockId");
CREATE UNIQUE INDEX "Lote_tenantId_restockId_id_key" ON "Lote" ("tenantId","restockId","id");

ALTER TABLE purchase_allocations
  ADD COLUMN "restockId" TEXT,
  ADD CONSTRAINT "purchase_allocations_restock_lote_fkey" FOREIGN KEY ("tenantId","restockId","loteId")
    REFERENCES "Lote" ("tenantId","restockId","id") ON DELETE RESTRICT ON UPDATE CASCADE,
  DROP CONSTRAINT purchase_allocations_source_check,
  ADD CONSTRAINT purchase_allocations_source_check CHECK (
    ("restockId" IS NULL AND (
      ("compraDocumentoItemId" IS NOT NULL AND "recepcionItemId" IS NULL AND "inventarioInicialFuenteId" IS NULL)
      OR ("compraDocumentoItemId" IS NULL AND "recepcionItemId" IS NOT NULL AND "loteId" IS NOT NULL AND "inventarioInicialFuenteId" IS NULL)
      OR ("compraDocumentoItemId" IS NULL AND "recepcionItemId" IS NULL AND "loteId" IS NOT NULL AND "inventarioInicialFuenteId" IS NOT NULL AND "purchaseReceiptInvoiceAllocationId" IS NULL)
    )) OR ("restockId" IS NOT NULL AND "compraDocumentoItemId" IS NULL
      AND "recepcionItemId" IS NULL AND "inventarioInicialFuenteId" IS NULL
      AND "purchaseReceiptInvoiceAllocationId" IS NULL AND "loteId" IS NOT NULL
      AND cantidad > 0 AND "costoUnitarioSnapshot" IS NOT NULL AND "costoUnitarioSnapshot" >= 0
      AND "fifoMonedaOrigen" IS NOT NULL AND "fifoFechaFuente" IS NOT NULL));
CREATE INDEX "purchase_allocations_tenantId_restockId_loteId_idx"
  ON purchase_allocations ("tenantId","restockId","loteId");

-- La FK compuesta es nullable; impedir etiquetar un lote RESTOCK como otra fuente.
CREATE FUNCTION enforce_restock_allocation_source() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."restockId" IS NULL AND EXISTS (
    SELECT 1 FROM "Lote" WHERE "tenantId" = NEW."tenantId" AND id = NEW."loteId" AND "restockId" IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'Lote RESTOCK requiere fuente RESTOCK' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER purchase_allocations_restock_source_guard
  BEFORE INSERT OR UPDATE OF "tenantId","loteId","restockId" ON purchase_allocations
  FOR EACH ROW EXECUTE FUNCTION enforce_restock_allocation_source();

-- La fuente y su evidencia se fijan al crear el lote nuevo, nunca por reclasificación.
CREATE FUNCTION protect_restock_lote_source() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF ROW(NEW."restockId", NEW."monedaRestock", NEW."costoRestock")
     IS DISTINCT FROM ROW(OLD."restockId", OLD."monedaRestock", OLD."costoRestock") THEN
    RAISE EXCEPTION 'Fuente RESTOCK inmutable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER lote_restock_source_guard
  BEFORE UPDATE OF "restockId","monedaRestock","costoRestock" ON "Lote"
  FOR EACH ROW EXECUTE FUNCTION protect_restock_lote_source();

COMMIT;
