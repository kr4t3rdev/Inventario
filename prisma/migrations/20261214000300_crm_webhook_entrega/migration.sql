-- Estado por destino/evento con lease; no se siembra ni entrega evento real.
CREATE TABLE "crm_webhook_entrega" (
  "tenantId" TEXT NOT NULL, "id" TEXT NOT NULL, "destinoId" TEXT NOT NULL, "eventoId" TEXT NOT NULL,
  "estado" TEXT NOT NULL DEFAULT 'PENDIENTE', "intentos" INTEGER NOT NULL DEFAULT 0,
  "proximoIntento" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP, "leaseToken" TEXT, "leaseVence" TIMESTAMP(3),
  "ultimoStatus" INTEGER, "motivo" TEXT, "enviadoEn" TIMESTAMP(3), "terminalEn" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "crm_webhook_entrega_pkey" PRIMARY KEY ("tenantId", "id"),
  CONSTRAINT "crm_webhook_entrega_tenantId_destinoId_fkey" FOREIGN KEY ("tenantId", "destinoId")
    REFERENCES "crm_webhook_destino"("tenantId", "destinoId") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "crm_webhook_entrega_tenantId_eventoId_fkey" FOREIGN KEY ("tenantId", "eventoId")
    REFERENCES "crm_evento_lealtad_outbox"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "crm_webhook_entrega_estado_check" CHECK (
    "id" ~ '^crm-delivery-v1-[a-f0-9]{64}$' AND "intentos" BETWEEN 0 AND 6
    AND ("ultimoStatus" IS NULL OR "ultimoStatus" BETWEEN 100 AND 599)
    AND ("motivo" IS NULL OR "motivo" IN ('HTTP_TERMINAL','MAX_INTENTOS','CONFIGURACION','LEASE_AGOTADO'))
    AND (("estado" = 'EN_PROCESO') = ("leaseToken" IS NOT NULL AND "leaseVence" IS NOT NULL))
    AND (("leaseToken" IS NULL) = ("leaseVence" IS NULL))
    AND (("estado" IN ('PENDIENTE','REINTENTO')) = ("proximoIntento" IS NOT NULL))
    AND (("estado" = 'ENVIADO') = ("enviadoEn" IS NOT NULL))
    AND (("estado" = 'FALLO_TERMINAL') = ("terminalEn" IS NOT NULL AND "motivo" IS NOT NULL))
    AND (("terminalEn" IS NULL) = ("motivo" IS NULL))
    AND (("estado" = 'PENDIENTE' AND "intentos" = 0) OR
      ("estado" = 'REINTENTO' AND "intentos" BETWEEN 1 AND 5) OR
      ("estado" IN ('EN_PROCESO','ENVIADO','FALLO_TERMINAL') AND "intentos" BETWEEN 1 AND 6))
  )
);
CREATE UNIQUE INDEX "crm_webhook_entrega_tenantId_destinoId_eventoId_key" ON "crm_webhook_entrega"("tenantId", "destinoId", "eventoId");
CREATE INDEX "crm_webhook_entrega_tenantId_estado_proximoIntento_idx" ON "crm_webhook_entrega"("tenantId", "estado", "proximoIntento");
CREATE INDEX "crm_webhook_entrega_tenantId_estado_leaseVence_idx" ON "crm_webhook_entrega"("tenantId", "estado", "leaseVence");
