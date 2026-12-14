-- Cursor/observabilidad de cron; no se programa ejecución ni se siembran filas.
CREATE TABLE "crm_analytics_cursor" (
  "tenantId" TEXT PRIMARY KEY,
  "jornada" TEXT, "estado" TEXT NOT NULL DEFAULT 'PENDIENTE', "intentos" INTEGER NOT NULL DEFAULT 0,
  "ultimoIntentoEn" TIMESTAMP(3), "proximoIntentoEn" TIMESTAMP(3), "leaseToken" TEXT, "leaseVence" TIMESTAMP(3),
  "fallosConsecutivos" INTEGER NOT NULL DEFAULT 0, "alertaPendiente" BOOLEAN NOT NULL DEFAULT false,
  "ultimaFinalizacionEn" TIMESTAMP(3), "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "crm_analytics_cursor_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("tenantId") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "crm_analytics_cursor_estado_check" CHECK (
    "fallosConsecutivos" >= 0 AND "intentos" BETWEEN 0 AND 3
    AND (("estado" = 'EN_PROCESO') = ("leaseToken" IS NOT NULL AND "leaseVence" IS NOT NULL))
    AND (("leaseToken" IS NULL) = ("leaseVence" IS NULL))
    AND (("estado" = 'REINTENTO') = ("proximoIntentoEn" IS NOT NULL))
    AND (("jornada" IS NULL AND "estado" = 'PENDIENTE' AND "intentos" = 0 AND "ultimoIntentoEn" IS NULL)
      OR ("jornada" IS NOT NULL AND "jornada" ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' AND "intentos" BETWEEN 1 AND 3
        AND "ultimoIntentoEn" IS NOT NULL AND "estado" IN ('EN_PROCESO','COMPLETO','REINTENTO','AGOTADO')))
  )
);
CREATE TABLE "crm_analytics_ejecucion" (
  "tenantId" TEXT NOT NULL, "jornada" TEXT NOT NULL, "intento" INTEGER NOT NULL,
  "estado" TEXT NOT NULL DEFAULT 'EN_PROCESO', "iniciadoEn" TIMESTAMP(3) NOT NULL, "finalizadoEn" TIMESTAMP(3),
  "clientesActualizados" INTEGER NOT NULL DEFAULT 0, "basketParesActualizados" INTEGER NOT NULL DEFAULT 0,
  "cohortesActualizadas" INTEGER NOT NULL DEFAULT 0, "churnClientesActualizados" INTEGER NOT NULL DEFAULT 0,
  CONSTRAINT "crm_analytics_ejecucion_pkey" PRIMARY KEY ("tenantId", "jornada", "intento"),
  CONSTRAINT "crm_analytics_ejecucion_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("tenantId") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "crm_analytics_ejecucion_estado_check" CHECK (
    "jornada" ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' AND "intento" BETWEEN 1 AND 3
    AND "estado" IN ('EN_PROCESO','EXITO','PARCIAL','FALLO','OCUPADO','EXPIRADO')
    AND (("estado" = 'EN_PROCESO') = ("finalizadoEn" IS NULL))
    AND ("finalizadoEn" IS NULL OR "finalizadoEn" >= "iniciadoEn")
    AND LEAST("clientesActualizados","basketParesActualizados","cohortesActualizadas","churnClientesActualizados") >= 0
  )
);
CREATE INDEX "crm_analytics_ejecucion_tenantId_iniciadoEn_idx" ON "crm_analytics_ejecucion"("tenantId", "iniciadoEn");
