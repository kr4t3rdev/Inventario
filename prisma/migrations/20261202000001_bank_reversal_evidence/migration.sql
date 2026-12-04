CREATE TABLE "EvidenciaReversoBancario" (
    "tenantId" TEXT NOT NULL,
    "origenTipo" TEXT NOT NULL,
    "origenId" TEXT NOT NULL,
    "cuentaId" TEXT NOT NULL,
    "moneda" TEXT NOT NULL,
    "montoOriginalFirmado" DECIMAL(65,30) NOT NULL,
    "fechaOriginal" TIMESTAMP(3) NOT NULL,
    "fechaReverso" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "EvidenciaReversoBancario_pkey" PRIMARY KEY ("tenantId","origenTipo","origenId")
);

CREATE INDEX "EvidenciaReversoBancario_tenantId_cuentaId_fechaOriginal_idx"
    ON "EvidenciaReversoBancario"("tenantId", "cuentaId", "fechaOriginal");
CREATE INDEX "EvidenciaReversoBancario_tenantId_cuentaId_fechaReverso_idx"
    ON "EvidenciaReversoBancario"("tenantId", "cuentaId", "fechaReverso");
