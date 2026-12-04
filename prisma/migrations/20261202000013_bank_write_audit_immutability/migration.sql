CREATE FUNCTION impedir_modificacion_auditoria_bancaria()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
    RAISE EXCEPTION 'La auditoría bancaria es inmutable'
        USING ERRCODE = '55000';
END;
$$;

CREATE TRIGGER impedir_edicion_auditoria_bancaria
    BEFORE UPDATE OR DELETE ON "auditoria_escrituras_bancarias"
    FOR EACH ROW EXECUTE FUNCTION impedir_modificacion_auditoria_bancaria();

CREATE TRIGGER impedir_truncate_auditoria_bancaria
    BEFORE TRUNCATE ON "auditoria_escrituras_bancarias"
    FOR EACH STATEMENT EXECUTE FUNCTION impedir_modificacion_auditoria_bancaria();
