CREATE TABLE "VentaMovilRecibo" (
  "tenantId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "clave" UUID NOT NULL,
  "huella" TEXT NOT NULL,
  "ventaId" TEXT NOT NULL UNIQUE,
  PRIMARY KEY ("tenantId", "userId", "clave")
);
