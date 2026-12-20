BEGIN;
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
      AND "monedaRestock" ~ '^[A-Z]{3,8}$' AND "costoRestock" >= 0)),
  ADD FOREIGN KEY ("tenantId","restockId","productoId")
    REFERENCES "CompraProducto" ("tenantId","compraProductoId","productoId")
    ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE UNIQUE INDEX "Lote_restockId_key" ON "Lote" ("restockId");
CREATE UNIQUE INDEX "Lote_tenantId_restockId_id_key" ON "Lote" ("tenantId","restockId","id");
ALTER TABLE purchase_allocations
  ADD COLUMN "restockId" TEXT,
  ADD FOREIGN KEY ("tenantId","restockId","loteId")
    REFERENCES "Lote" ("tenantId","restockId","id") ON DELETE RESTRICT ON UPDATE CASCADE,
  DROP CONSTRAINT purchase_allocations_source_check,
  ADD CONSTRAINT purchase_allocations_source_check CHECK (
    num_nonnulls("compraDocumentoItemId","recepcionItemId","inventarioInicialFuenteId","restockId") = 1
    AND ("compraDocumentoItemId" IS NOT NULL OR "loteId" IS NOT NULL)
    AND ("restockId" IS NULL OR ("cantidad" > 0 AND "costoUnitarioSnapshot" IS NOT NULL
      AND "fifoMonedaOrigen" IS NOT NULL AND "fifoFechaFuente" IS NOT NULL)));
COMMIT;
