-- Outbox interno retenido; sin backfill ni consumidor de red.
CREATE TABLE "crm_evento_lealtad_outbox" (
    "tenantId" TEXT NOT NULL,
    "id" TEXT NOT NULL,
    "tipo" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "referenciaId" TEXT NOT NULL,
    "clienteId" TEXT NOT NULL,
    "datos" JSONB NOT NULL,
    "ocurridoEn" TIMESTAMP(3) NOT NULL,
    "estado" TEXT NOT NULL DEFAULT 'RETENIDO',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "crm_evento_lealtad_outbox_pkey" PRIMARY KEY ("tenantId", "id"),
    CONSTRAINT "crm_evento_lealtad_outbox_tenantId_fkey" FOREIGN KEY ("tenantId")
      REFERENCES "tenants"("tenantId") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "crm_evento_lealtad_identidad_key"
    ON "crm_evento_lealtad_outbox"("tenantId", "tipo", "referenciaId", "version");
CREATE INDEX "crm_evento_lealtad_estado_idx"
    ON "crm_evento_lealtad_outbox"("tenantId", "estado", "createdAt");
