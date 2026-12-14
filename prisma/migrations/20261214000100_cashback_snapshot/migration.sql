-- Snapshot histórico explícito; programas/ventas legacy no adquieren cashback.
ALTER TABLE "ProgramaLealtad" ADD COLUMN "monedaCanje" TEXT;
ALTER TABLE "ProgramaLealtad" ADD CONSTRAINT "ProgramaLealtad_monedaCanje_check"
  CHECK ("monedaCanje" IS NULL OR "monedaCanje" ~ '^[A-Z]{3}$');
CREATE UNIQUE INDEX "ProgramaLealtad_tenantId_programaId_key" ON "ProgramaLealtad"("tenantId", "programaId");

ALTER TABLE "CuponUso" ADD COLUMN "cashbackProgramaId" TEXT,
  ADD COLUMN "cashbackMoneda" TEXT,
  ADD COLUMN "cashbackPorcentajeBps" INTEGER,
  ADD COLUMN "cashbackBaseCentavos" INTEGER,
  ADD COLUMN "cashbackRecompensaCentavos" INTEGER,
  ADD COLUMN "cashbackPuntos" INTEGER,
  ADD COLUMN "cashbackPuntosMinimos" INTEGER,
  ADD COLUMN "cashbackValorCanjeCentavos" INTEGER;
CREATE UNIQUE INDEX "CuponUso_tenantId_usoId_key" ON "CuponUso"("tenantId", "usoId");
ALTER TABLE "CuponUso" ADD CONSTRAINT "CuponUso_cashback_snapshot_check" CHECK (
  (num_nonnulls("cashbackProgramaId", "cashbackMoneda", "cashbackPorcentajeBps", "cashbackBaseCentavos",
    "cashbackRecompensaCentavos", "cashbackPuntos", "cashbackPuntosMinimos", "cashbackValorCanjeCentavos") = 0)
  OR (num_nonnulls("cashbackProgramaId", "cashbackMoneda", "cashbackPorcentajeBps", "cashbackBaseCentavos",
    "cashbackRecompensaCentavos", "cashbackPuntos", "cashbackPuntosMinimos", "cashbackValorCanjeCentavos") = 8
    AND "clienteId" IS NOT NULL AND "descuentoAplicado" = 0 AND "cashbackMoneda" ~ '^[A-Z]{3}$'
    AND "cashbackPorcentajeBps" BETWEEN 1 AND 10000 AND "cashbackBaseCentavos" > 0
    AND "cashbackRecompensaCentavos" BETWEEN 1 AND "cashbackBaseCentavos"
    AND "cashbackPuntos" > 0 AND "cashbackPuntosMinimos" > 0 AND "cashbackValorCanjeCentavos" > 0)
);
ALTER TABLE "CuponUso" ADD CONSTRAINT "CuponUso_tenantId_cashbackProgramaId_fkey"
  FOREIGN KEY ("tenantId", "cashbackProgramaId") REFERENCES "ProgramaLealtad"("tenantId", "programaId")
  ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "CuponCashbackLinea" (
  "tenantId" TEXT NOT NULL, "usoId" TEXT NOT NULL, "ventaItemId" TEXT NOT NULL,
  "cantidadOriginal" INTEGER NOT NULL CHECK ("cantidadOriginal" > 0),
  "baseElegibleCentavos" INTEGER NOT NULL CHECK ("baseElegibleCentavos" > 0),
  CONSTRAINT "CuponCashbackLinea_pkey" PRIMARY KEY ("tenantId", "usoId", "ventaItemId"),
  CONSTRAINT "CuponCashbackLinea_tenantId_usoId_fkey" FOREIGN KEY ("tenantId", "usoId")
    REFERENCES "CuponUso"("tenantId", "usoId") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX "CuponCashbackLinea_tenantId_ventaItemId_idx" ON "CuponCashbackLinea"("tenantId", "ventaItemId");
