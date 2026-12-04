BEGIN;

LOCK TABLE "StockUbicacion" IN SHARE ROW EXCLUSIVE MODE;

CREATE TABLE "auditoria_escrituras_inventario" (
    "secuencia" BIGSERIAL PRIMARY KEY,
    "tenantId" TEXT NOT NULL,
    "stockId" TEXT NOT NULL,
    "productoId" TEXT NOT NULL,
    "tipoUbicacion" TEXT NOT NULL,
    "ubicacionId" TEXT NOT NULL,
    "operacion" TEXT NOT NULL,
    "transaccion" TEXT NOT NULL,
    "registradaAt" TIMESTAMPTZ(3) NOT NULL DEFAULT clock_timestamp(),
    "cantidadAntes" INTEGER,
    "cantidadDespues" INTEGER,
    "identidadAntes" JSONB
);

CREATE INDEX "auditoria_escrituras_inventario_tenantId_stockId_registradaAt_idx"
    ON "auditoria_escrituras_inventario" ("tenantId", "stockId", "registradaAt");

CREATE FUNCTION registrar_escritura_inventario() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, public AS $$
DECLARE
    identidad_anterior jsonb;
BEGIN
    IF TG_OP = 'UPDATE' THEN
        IF (OLD."tenantId", OLD."id", OLD."productoId", OLD."tipoUbicacion", OLD."ubicacionId")
            IS DISTINCT FROM
           (NEW."tenantId", NEW."id", NEW."productoId", NEW."tipoUbicacion", NEW."ubicacionId") THEN
            identidad_anterior := jsonb_build_object(
                'tenantId', OLD."tenantId", 'stockId', OLD."id", 'productoId', OLD."productoId",
                'tipoUbicacion', OLD."tipoUbicacion", 'ubicacionId', OLD."ubicacionId"
            );
        ELSIF OLD."cantidad" IS NOT DISTINCT FROM NEW."cantidad" THEN
            RETURN NULL;
        END IF;
    END IF;

    INSERT INTO public."auditoria_escrituras_inventario" (
        "tenantId", "stockId", "productoId", "tipoUbicacion", "ubicacionId",
        "operacion", "transaccion", "cantidadAntes", "cantidadDespues", "identidadAntes"
    ) VALUES (
        COALESCE(NEW."tenantId", OLD."tenantId"), COALESCE(NEW."id", OLD."id"),
        COALESCE(NEW."productoId", OLD."productoId"), COALESCE(NEW."tipoUbicacion", OLD."tipoUbicacion"),
        COALESCE(NEW."ubicacionId", OLD."ubicacionId"), TG_OP, pg_current_xact_id()::text,
        OLD."cantidad", NEW."cantidad", identidad_anterior
    );
    RETURN NULL;
END;
$$;

CREATE TRIGGER auditar_escritura_inventario
AFTER INSERT OR UPDATE OR DELETE ON "StockUbicacion"
FOR EACH ROW EXECUTE FUNCTION registrar_escritura_inventario();

INSERT INTO "auditoria_escrituras_inventario" (
    "tenantId", "stockId", "productoId", "tipoUbicacion", "ubicacionId",
    "operacion", "transaccion", "registradaAt", "cantidadDespues"
)
SELECT "tenantId", "id", "productoId", "tipoUbicacion", "ubicacionId",
       'ANCLA', pg_current_xact_id()::text, statement_timestamp(), "cantidad"
FROM "StockUbicacion";

COMMIT;
