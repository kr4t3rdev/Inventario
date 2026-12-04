BEGIN;

LOCK TABLE "StockUbicacion", "StockMoveLine" IN SHARE ROW EXCLUSIVE MODE;

CREATE TABLE "auditoria_movimientos_inventario" (
    "secuencia" BIGSERIAL PRIMARY KEY,
    "movimientoId" TEXT NOT NULL UNIQUE,
    "tenantId" TEXT NOT NULL,
    "productoId" TEXT NOT NULL,
    "tipoUbicacion" TEXT NOT NULL,
    "ubicacionId" TEXT NOT NULL,
    "cantidad" INTEGER NOT NULL,
    "transaccion" TEXT NOT NULL,
    "registradaAt" TIMESTAMPTZ(3) NOT NULL DEFAULT clock_timestamp(),
    "fechaEfectiva" TIMESTAMPTZ(3) NOT NULL
);

CREATE INDEX "auditoria_movimientos_inventario_tenant_registrada_idx"
    ON "auditoria_movimientos_inventario" ("tenantId", "registradaAt");

CREATE FUNCTION registrar_movimiento_inventario() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, public AS $$
BEGIN
    IF TG_OP <> 'INSERT' THEN
        RAISE EXCEPTION 'El kardex es inmutable; registre un movimiento compensatorio';
    END IF;
    INSERT INTO public."auditoria_movimientos_inventario" (
        "movimientoId", "tenantId", "productoId", "tipoUbicacion", "ubicacionId",
        "cantidad", "transaccion", "fechaEfectiva"
    ) VALUES (
        NEW."id", NEW."tenantId", NEW."productoId", NEW."tipoUbicacion",
        NEW."ubicacionId", NEW."cantidad", pg_current_xact_id()::text,
        NEW."createdAt" AT TIME ZONE 'UTC'
    );
    RETURN NULL;
END;
$$;

CREATE TRIGGER auditar_movimiento_inventario
AFTER INSERT ON "StockMoveLine"
FOR EACH ROW EXECUTE FUNCTION registrar_movimiento_inventario();

CREATE TRIGGER impedir_truncado_kardex
BEFORE TRUNCATE ON "StockMoveLine"
FOR EACH STATEMENT EXECUTE FUNCTION registrar_movimiento_inventario();

CREATE FUNCTION rechazar_mutacion_auditoria_movimiento_inventario()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
    RAISE EXCEPTION 'La auditoría de movimientos de inventario es inmutable';
END;
$$;

CREATE TRIGGER inmutable_auditoria_movimientos_inventario
BEFORE UPDATE OR DELETE OR TRUNCATE ON "auditoria_movimientos_inventario"
FOR EACH STATEMENT EXECUTE FUNCTION rechazar_mutacion_auditoria_movimiento_inventario();

WITH limite AS (
    SELECT statement_timestamp()::timestamptz(3) AS fecha,
           pg_current_xact_id()::text AS transaccion
), captura AS (
    INSERT INTO "auditoria_escrituras_inventario" (
        "tenantId", "stockId", "productoId", "tipoUbicacion", "ubicacionId",
        "operacion", "transaccion", "registradaAt", "cantidadDespues"
    )
    SELECT stock."tenantId", stock."id", stock."productoId", stock."tipoUbicacion",
           stock."ubicacionId", 'ANCLA', limite.transaccion, limite.fecha, stock."cantidad"
      FROM "StockUbicacion" stock CROSS JOIN limite
    RETURNING "secuencia"
)
UPDATE "captura_inicial_auditoria_inventario" AS anchor
   SET "registradaAt" = limite.fecha,
       "hastaSecuencia" = GREATEST(
           COALESCE((SELECT MAX("secuencia") FROM captura), 0),
           COALESCE((SELECT MAX("secuencia") FROM "auditoria_escrituras_inventario"), 0)
       ),
       "transaccion" = limite.transaccion
  FROM limite
 WHERE anchor."id" = 'stock-ubicacion';

COMMIT;
