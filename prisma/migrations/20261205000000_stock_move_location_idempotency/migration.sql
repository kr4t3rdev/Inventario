-- La ubicación hija describe el destino del movimiento, pero no identifica el
-- evento de negocio. La secuencia distingue líneas legítimas del mismo origen.
-- Abortar si hay filas que colisionarían; deben reconciliarse antes de aplicar.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM "StockMoveLine"
    GROUP BY "tenantId", "tipoOrigen", "origenId", "productoId", "tipoUbicacion", "ubicacionId", "secuencia"
    HAVING COUNT(*) > 1
  ) THEN
    RAISE EXCEPTION 'StockMoveLine contiene eventos duplicados al excluir ubicacionHijaKey; concilie los movimientos antes de aplicar esta migracion';
  END IF;
END $$;

DROP INDEX IF EXISTS "StockMoveLine_eventoKey_key";
CREATE UNIQUE INDEX "StockMoveLine_eventoKey_key"
  ON "StockMoveLine"(
    "tenantId", "tipoOrigen", "origenId", "productoId", "tipoUbicacion",
    "ubicacionId", "secuencia"
  );
