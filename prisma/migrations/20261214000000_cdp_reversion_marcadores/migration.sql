-- Solo evidencia acumulada de ajustes futuros; no recalcular compras históricas.
ALTER TABLE "Venta" ADD COLUMN "cdpImporteRevertido" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "cdpFrecuenciaRevertida" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Venta" ADD CONSTRAINT "Venta_cdpImporteRevertido_nonnegative"
  CHECK ("cdpImporteRevertido" >= 0);
