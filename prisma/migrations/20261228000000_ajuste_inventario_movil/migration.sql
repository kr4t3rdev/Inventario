ALTER TABLE "AjusteInventario"
ADD COLUMN "operacionMovilId" UUID,
ADD COLUMN "versionStockMovil" TEXT;

CREATE UNIQUE INDEX "AjusteInventario_tenantId_operacionMovilId_key"
ON "AjusteInventario"("tenantId", "operacionMovilId");
