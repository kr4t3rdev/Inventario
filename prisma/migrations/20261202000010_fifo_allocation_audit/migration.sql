CREATE TABLE "auditoria_consumos_fifo" (
    "secuencia" BIGSERIAL PRIMARY KEY,
    "asignacionId" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "ventaItemId" TEXT NOT NULL,
    "productoId" TEXT,
    "operacion" TEXT NOT NULL CHECK ("operacion" IN ('SNAPSHOT', 'INSERT', 'UPDATE', 'DELETE')),
    "transaccion" TEXT NOT NULL,
    "registradaAt" TIMESTAMPTZ(3) NOT NULL DEFAULT clock_timestamp(),
    "fechaEfectiva" TIMESTAMPTZ(3),
    "antes" JSONB,
    "despues" JSONB
);

CREATE TABLE "auditoria_consumos_fifo_cobertura" (
    "id" TEXT PRIMARY KEY CHECK ("id" = 'purchase-allocation'),
    "capturadaAt" TIMESTAMPTZ(3) NOT NULL DEFAULT clock_timestamp()
);

INSERT INTO "auditoria_consumos_fifo_cobertura" ("id") VALUES ('purchase-allocation');

CREATE INDEX "auditoria_consumos_fifo_tenant_producto_fecha_idx"
    ON "auditoria_consumos_fifo" ("tenantId", "productoId", "fechaEfectiva", "secuencia");

CREATE FUNCTION registrar_consumo_fifo() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, public AS $$
DECLARE
    v_asignacion_id TEXT := COALESCE(NEW."id", OLD."id");
    v_tenant_id TEXT := COALESCE(NEW."tenantId", OLD."tenantId");
    v_venta_item_id TEXT := COALESCE(NEW."ventaItemId", OLD."ventaItemId");
    v_producto_id TEXT;
    v_fecha_venta TIMESTAMPTZ;
    v_fecha_efectiva TIMESTAMPTZ;
BEGIN
    SELECT vi."productoId",
           COALESCE(v."costoVentaFecha", v."createdAt") AT TIME ZONE 'UTC'
      INTO v_producto_id, v_fecha_venta
      FROM public.venta_items vi
      JOIN public."Venta" v ON v."ventaId" = vi."ventaId"
     WHERE vi."id" = v_venta_item_id;

    IF TG_OP = 'INSERT' THEN
        v_fecha_efectiva := v_fecha_venta;
    ELSE
        v_fecha_efectiva := clock_timestamp();
    END IF;

    INSERT INTO public."auditoria_consumos_fifo" (
        "asignacionId", "tenantId", "ventaItemId", "productoId", "operacion",
        "transaccion", "fechaEfectiva", "antes", "despues"
    ) VALUES (
        v_asignacion_id, v_tenant_id, v_venta_item_id, v_producto_id, TG_OP,
        pg_current_xact_id()::text, v_fecha_efectiva,
        CASE WHEN TG_OP IN ('UPDATE', 'DELETE') THEN to_jsonb(OLD) END,
        CASE WHEN TG_OP IN ('INSERT', 'UPDATE') THEN to_jsonb(NEW) END
    );
    RETURN NULL;
END;
$$;

CREATE TRIGGER auditar_consumo_fifo
AFTER INSERT OR UPDATE OR DELETE ON "purchase_allocations"
FOR EACH ROW EXECUTE FUNCTION registrar_consumo_fifo();

INSERT INTO "auditoria_consumos_fifo" (
    "asignacionId", "tenantId", "ventaItemId", "productoId", "operacion",
    "transaccion", "registradaAt", "fechaEfectiva", "despues"
)
SELECT pa."id", pa."tenantId", pa."ventaItemId", vi."productoId", 'SNAPSHOT',
       'migration-baseline', cobertura."capturadaAt",
       COALESCE(v."costoVentaFecha", v."createdAt") AT TIME ZONE 'UTC', to_jsonb(pa)
  FROM public."purchase_allocations" pa
  JOIN public.venta_items vi ON vi."id" = pa."ventaItemId"
  JOIN public."Venta" v ON v."ventaId" = vi."ventaId"
 CROSS JOIN public."auditoria_consumos_fifo_cobertura" cobertura
 WHERE cobertura."id" = 'purchase-allocation';

CREATE FUNCTION rechazar_mutacion_auditoria_fifo() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, public AS $$
BEGIN
    RAISE EXCEPTION 'AUDIT_FIFO_IMMUTABLE';
END;
$$;

CREATE TRIGGER proteger_auditoria_consumos_fifo
BEFORE UPDATE OR DELETE ON "auditoria_consumos_fifo"
FOR EACH ROW EXECUTE FUNCTION rechazar_mutacion_auditoria_fifo();

CREATE TRIGGER proteger_truncate_auditoria_consumos_fifo
BEFORE TRUNCATE ON "auditoria_consumos_fifo"
FOR EACH STATEMENT EXECUTE FUNCTION rechazar_mutacion_auditoria_fifo();

CREATE TRIGGER proteger_cobertura_consumos_fifo
BEFORE UPDATE OR DELETE ON "auditoria_consumos_fifo_cobertura"
FOR EACH ROW EXECUTE FUNCTION rechazar_mutacion_auditoria_fifo();

CREATE TRIGGER proteger_truncate_cobertura_consumos_fifo
BEFORE TRUNCATE ON "auditoria_consumos_fifo_cobertura"
FOR EACH STATEMENT EXECUTE FUNCTION rechazar_mutacion_auditoria_fifo();
