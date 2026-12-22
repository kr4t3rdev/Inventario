-- Preservar valor histórico entero; permitir costos en escala funcional de 4 decimales.
ALTER TABLE "StockMoveLine"
  ALTER COLUMN "costoUnitario" TYPE DECIMAL(20,4) USING "costoUnitario"::DECIMAL(20,4),
  ALTER COLUMN "costoTotal" TYPE DECIMAL(20,4) USING "costoTotal"::DECIMAL(20,4);
