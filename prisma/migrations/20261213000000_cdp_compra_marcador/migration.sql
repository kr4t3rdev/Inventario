-- NULL identifica compras anteriores: se conserva su agregado sin backfill especulativo.
ALTER TABLE "Venta" ADD COLUMN "cdpCompraProcesada" BOOLEAN;
ALTER TABLE "Venta" ALTER COLUMN "cdpCompraProcesada" SET DEFAULT false;
