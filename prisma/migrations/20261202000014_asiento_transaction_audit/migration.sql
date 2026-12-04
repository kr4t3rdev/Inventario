ALTER TABLE "asientos" ADD COLUMN "transaccion" TEXT;

CREATE FUNCTION registrar_transaccion_asiento() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
    NEW."transaccion" := pg_current_xact_id()::text;
    RETURN NEW;
END;
$$;

CREATE TRIGGER registrar_transaccion_asiento
    BEFORE INSERT ON "asientos"
    FOR EACH ROW EXECUTE FUNCTION registrar_transaccion_asiento();

CREATE FUNCTION proteger_transaccion_asiento() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
    IF OLD."transaccion" IS DISTINCT FROM NEW."transaccion" THEN
        RAISE EXCEPTION 'La transacción de origen del asiento es inmutable'
            USING ERRCODE = '55000';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER proteger_transaccion_asiento
    BEFORE UPDATE OF "transaccion" ON "asientos"
    FOR EACH ROW EXECUTE FUNCTION proteger_transaccion_asiento();
