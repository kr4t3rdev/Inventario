ALTER TABLE "EvidenciaReversoBancario"
    DROP CONSTRAINT "EvidenciaReversoBancario_pkey",
    ADD CONSTRAINT "EvidenciaReversoBancario_pkey"
    PRIMARY KEY ("tenantId", "origenTipo", "origenId", "cuentaId");
