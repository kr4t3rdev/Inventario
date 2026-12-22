-- El CPP puede contener fracciones: documentos de inventario conservan el valor exacto a escala 4.
ALTER TABLE "AjusteInventario"
  ALTER COLUMN "costoUnitario" TYPE DECIMAL(20,4),
  ALTER COLUMN "costoTotal" TYPE DECIMAL(20,4);
ALTER TABLE "Merma" ALTER COLUMN "costoTotal" TYPE DECIMAL(20,4);
ALTER TABLE "Transferencia"
  ALTER COLUMN "costoUnitario" TYPE DECIMAL(20,4),
  ALTER COLUMN "costoTotal" TYPE DECIMAL(20,4);
