CREATE TABLE "auditoria_escrituras_bancarias" (
    "secuencia" BIGSERIAL PRIMARY KEY,
    "tenantId" TEXT NOT NULL,
    "cuentaId" TEXT NOT NULL,
    "operacion" TEXT NOT NULL,
    "transaccion" TEXT NOT NULL,
    "registradaAt" TIMESTAMPTZ(3) NOT NULL DEFAULT clock_timestamp(),
    "saldoAntes" DOUBLE PRECISION,
    "saldoDespues" DOUBLE PRECISION,
    "monedaAntes" TEXT,
    "monedaDespues" TEXT,
    "cuentaMayorAntes" TEXT,
    "cuentaMayorDespues" TEXT
);

CREATE INDEX "auditoria_escrituras_bancarias_tenantId_cuentaId_registradaAt_idx"
    ON "auditoria_escrituras_bancarias" ("tenantId", "cuentaId", "registradaAt");

CREATE FUNCTION registrar_escritura_bancaria() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, public AS $$
BEGIN
    IF TG_OP = 'UPDATE' AND
        (OLD."saldo", OLD."moneda", OLD."cuentaContableInicialId", OLD."tenantId", OLD."cuentaId")
        IS NOT DISTINCT FROM
        (NEW."saldo", NEW."moneda", NEW."cuentaContableInicialId", NEW."tenantId", NEW."cuentaId") THEN
        RETURN NULL;
    END IF;
    INSERT INTO public."auditoria_escrituras_bancarias" (
        "tenantId", "cuentaId", "operacion", "transaccion",
        "saldoAntes", "saldoDespues", "monedaAntes", "monedaDespues",
        "cuentaMayorAntes", "cuentaMayorDespues"
    ) VALUES (
        COALESCE(NEW."tenantId", OLD."tenantId"), COALESCE(NEW."cuentaId", OLD."cuentaId"),
        TG_OP, pg_current_xact_id()::text,
        OLD."saldo", NEW."saldo", OLD."moneda", NEW."moneda",
        OLD."cuentaContableInicialId", NEW."cuentaContableInicialId"
    );
    RETURN NULL;
END;
$$;

CREATE TRIGGER auditar_escritura_bancaria
AFTER INSERT OR UPDATE OR DELETE ON "CuentaBancaria"
FOR EACH ROW EXECUTE FUNCTION registrar_escritura_bancaria();
