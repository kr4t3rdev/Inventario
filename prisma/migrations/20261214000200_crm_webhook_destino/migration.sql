-- Destinos nuevos apagados; no migrar WebhookLealtad ni sus secretos.
CREATE TABLE "crm_webhook_destino" (
  "tenantId" TEXT NOT NULL, "destinoId" TEXT NOT NULL, "url" TEXT NOT NULL, "secretRef" TEXT NOT NULL,
  "eventos" TEXT[] NOT NULL, "activo" BOOLEAN NOT NULL DEFAULT false,
  "aprobadoPor" TEXT, "aprobadoEn" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "crm_webhook_destino_pkey" PRIMARY KEY ("tenantId", "destinoId"),
  CONSTRAINT "crm_webhook_destino_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("tenantId") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "crm_webhook_destino_aprobacion_check" CHECK (
    ("aprobadoPor" IS NULL) = ("aprobadoEn" IS NULL)
    AND (NOT "activo" OR ("aprobadoPor" IS NOT NULL AND length(btrim("aprobadoPor")) > 0 AND cardinality("eventos") > 0))
    AND "secretRef" ~ '^[A-Za-z0-9_-]{1,128}$'
    AND "url" ~ '^https://'
    AND "eventos" <@ ARRAY['COMPRA_COMPLETADA','puntos_acumulados','puntos_revertidos','cupon_redimido','cashback_acumulado','cashback_revertido']::TEXT[]
  )
);
CREATE INDEX "crm_webhook_destino_tenantId_activo_idx" ON "crm_webhook_destino"("tenantId", "activo");
