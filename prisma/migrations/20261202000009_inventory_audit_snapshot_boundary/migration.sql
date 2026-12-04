BEGIN;

LOCK TABLE "StockUbicacion" IN SHARE ROW EXCLUSIVE MODE;

CREATE TABLE "captura_inicial_auditoria_inventario" (
    "id" TEXT PRIMARY KEY,
    "registradaAt" TIMESTAMPTZ(3) NOT NULL,
    "hastaSecuencia" BIGINT NOT NULL,
    "transaccion" TEXT NOT NULL
);

WITH limite AS (
    SELECT statement_timestamp()::timestamptz(3) AS fecha, pg_current_xact_id()::text AS transaccion
), captura AS (
    INSERT INTO "auditoria_escrituras_inventario" (
        "tenantId", "stockId", "productoId", "tipoUbicacion", "ubicacionId",
        "operacion", "transaccion", "registradaAt", "cantidadDespues"
    )
    SELECT stock."tenantId", stock."id", stock."productoId", stock."tipoUbicacion",
           stock."ubicacionId", 'ANCLA', limite.transaccion, limite.fecha, stock."cantidad"
    FROM "StockUbicacion" AS stock CROSS JOIN limite
    RETURNING "secuencia"
)
INSERT INTO "captura_inicial_auditoria_inventario" (
    "id", "registradaAt", "hastaSecuencia", "transaccion"
)
SELECT 'stock-ubicacion', limite.fecha, GREATEST(
           COALESCE((SELECT MAX("secuencia") FROM captura), 0),
           COALESCE((SELECT MAX("secuencia") FROM "auditoria_escrituras_inventario"), 0)
       ), limite.transaccion
FROM limite;

COMMIT;
