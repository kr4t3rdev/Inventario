-- Expedientes humanos: no son evidencia de escrituras físicas ni checkpoints.
CREATE UNIQUE INDEX "CuentaBancaria_tenantId_cuentaId_key"
  ON "CuentaBancaria"("tenantId", "cuentaId");

CREATE TABLE "expedientes_recuperacion_bancaria" (
  "expedienteId" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "cuentaId" TEXT NOT NULL,
  "cuentaContableId" TEXT NOT NULL,
  "periodoOrigenId" TEXT NOT NULL,
  "moneda" TEXT NOT NULL,
  "corteExclusivo" TIMESTAMPTZ(3) NOT NULL,
  "zonaContable" TEXT NOT NULL,
  "saldoPropuesto" DECIMAL(20,4) NOT NULL,
  "evidencia" JSONB NOT NULL,
  "hashFuentes" TEXT NOT NULL,
  "versionCalculo" TEXT NOT NULL,
  "motivo" TEXT NOT NULL,
  "limitaciones" TEXT NOT NULL,
  "creadoPor" TEXT NOT NULL,
  "estadoInicial" TEXT NOT NULL DEFAULT 'PENDIENTE',
  "creadoAt" TIMESTAMPTZ(3) NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT "expedientes_recuperacion_bancaria_pkey" PRIMARY KEY ("expedienteId"),
  CONSTRAINT "exp_rec_estado_inicial_check" CHECK ("estadoInicial" = 'PENDIENTE'),
  CONSTRAINT "exp_rec_hash_check" CHECK ("hashFuentes" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "exp_rec_campos_check" CHECK (length(trim("moneda")) > 0 AND length(trim("zonaContable")) > 0 AND length(trim("versionCalculo")) > 0 AND length(trim("motivo")) > 0 AND length(trim("limitaciones")) > 0 AND length(trim("creadoPor")) > 0),
  CONSTRAINT "exp_rec_evidencia_check" CHECK (jsonb_typeof("evidencia") = 'object'),
  CONSTRAINT "exp_rec_tenant_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("tenantId") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "exp_rec_cuenta_fkey" FOREIGN KEY ("tenantId", "cuentaId") REFERENCES "CuentaBancaria"("tenantId", "cuentaId") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "exp_rec_mayor_fkey" FOREIGN KEY ("tenantId", "cuentaContableId") REFERENCES "cuentas_contables"("tenantId", "cuentaContableId") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "exp_rec_periodo_fkey" FOREIGN KEY ("tenantId", "periodoOrigenId") REFERENCES "periodos_contables"("tenantId", "periodoId") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "expedientes_recuperacion_bancaria_tenantId_expedienteId_key" ON "expedientes_recuperacion_bancaria"("tenantId", "expedienteId");
CREATE INDEX "exp_rec_alcance_idx" ON "expedientes_recuperacion_bancaria"("tenantId", "cuentaId", "moneda", "corteExclusivo");

CREATE TABLE "eventos_recuperacion_bancaria" (
  "secuencia" BIGSERIAL NOT NULL,
  "eventoId" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "expedienteId" TEXT NOT NULL,
  "tipo" TEXT NOT NULL,
  "actorId" TEXT NOT NULL,
  "motivo" TEXT NOT NULL,
  "hashEstado" TEXT,
  "registradoAt" TIMESTAMPTZ(3) NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT "eventos_recuperacion_bancaria_pkey" PRIMARY KEY ("eventoId"),
  CONSTRAINT "evento_rec_tipo_check" CHECK ("tipo" IN ('APROBACION', 'REVOCACION')),
  CONSTRAINT "evento_rec_datos_check" CHECK (length(trim("actorId")) > 0 AND length(trim("motivo")) > 0 AND ("hashEstado" IS NULL OR "hashEstado" ~ '^[0-9a-f]{64}$') AND ("tipo" <> 'APROBACION' OR "hashEstado" IS NOT NULL)),
  CONSTRAINT "evento_rec_expediente_fkey" FOREIGN KEY ("tenantId", "expedienteId") REFERENCES "expedientes_recuperacion_bancaria"("tenantId", "expedienteId") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "eventos_recuperacion_bancaria_secuencia_key" ON "eventos_recuperacion_bancaria"("secuencia");
CREATE INDEX "eventos_recuperacion_bancaria_tenantId_expedienteId_registr_idx" ON "eventos_recuperacion_bancaria"("tenantId", "expedienteId", "registradoAt");
CREATE UNIQUE INDEX "evento_rec_unico_tipo" ON "eventos_recuperacion_bancaria"("tenantId", "expedienteId", "tipo");

CREATE FUNCTION "recuperacion_bancaria_inmutable"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'La evidencia de recuperación bancaria es inmutable';
END;
$$;
CREATE TRIGGER "exp_rec_inmutable" BEFORE UPDATE OR DELETE OR TRUNCATE ON "expedientes_recuperacion_bancaria" FOR EACH STATEMENT EXECUTE FUNCTION "recuperacion_bancaria_inmutable"();
CREATE TRIGGER "evento_rec_inmutable" BEFORE UPDATE OR DELETE OR TRUNCATE ON "eventos_recuperacion_bancaria" FOR EACH STATEMENT EXECUTE FUNCTION "recuperacion_bancaria_inmutable"();

CREATE FUNCTION "fecha_real_expediente_recuperacion"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW."creadoAt" := clock_timestamp();
  RETURN NEW;
END;
$$;
CREATE TRIGGER "exp_rec_fecha_real" BEFORE INSERT ON "expedientes_recuperacion_bancaria" FOR EACH ROW EXECUTE FUNCTION "fecha_real_expediente_recuperacion"();

CREATE FUNCTION "validar_evento_recuperacion_bancaria"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM "expedientes_recuperacion_bancaria" WHERE "tenantId" = NEW."tenantId" AND "expedienteId" = NEW."expedienteId" FOR UPDATE;
  NEW."registradoAt" := clock_timestamp();
  NEW."secuencia" := nextval(pg_get_serial_sequence('eventos_recuperacion_bancaria', 'secuencia'));
  IF NEW."tipo" = 'REVOCACION' AND NOT EXISTS (
    SELECT 1 FROM "eventos_recuperacion_bancaria" WHERE "tenantId" = NEW."tenantId" AND "expedienteId" = NEW."expedienteId" AND "tipo" = 'APROBACION'
  ) THEN
    RAISE EXCEPTION 'No se puede revocar un expediente sin aprobación';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "evento_rec_validar" BEFORE INSERT ON "eventos_recuperacion_bancaria" FOR EACH ROW EXECUTE FUNCTION "validar_evento_recuperacion_bancaria"();
