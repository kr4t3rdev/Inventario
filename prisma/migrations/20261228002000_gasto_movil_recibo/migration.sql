CREATE TABLE "GastoMovilRecibo" (
  "tenantId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "clave" UUID NOT NULL,
  "huella" TEXT NOT NULL,
  "gastoId" TEXT NOT NULL,
  CONSTRAINT "GastoMovilRecibo_pkey" PRIMARY KEY ("tenantId", "userId", "clave")
);
