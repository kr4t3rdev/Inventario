-- Preserve the documentary receipt with its company-owned sale.
-- Validate existing references; do not backfill or infer missing evidence.
CREATE UNIQUE INDEX "Venta_tenantId_ventaId_key" ON "Venta"("tenantId", "ventaId");
CREATE UNIQUE INDEX "VentaMovilRecibo_tenantId_ventaId_key" ON "VentaMovilRecibo"("tenantId", "ventaId");

ALTER TABLE "VentaMovilRecibo"
ADD CONSTRAINT "VentaMovilRecibo_tenantId_ventaId_fkey"
FOREIGN KEY ("tenantId", "ventaId") REFERENCES "Venta"("tenantId", "ventaId")
ON DELETE RESTRICT ON UPDATE RESTRICT;
