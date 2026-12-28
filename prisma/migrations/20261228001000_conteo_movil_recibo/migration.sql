CREATE TABLE "ConteoMovilRecibo" (
  "tenantId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "clave" UUID NOT NULL,
  "huella" TEXT NOT NULL,
  "conteoId" TEXT NOT NULL,
  "pasada" INTEGER NOT NULL CHECK ("pasada" IN (1, 2)),
  CONSTRAINT "ConteoMovilRecibo_pkey" PRIMARY KEY ("tenantId", "userId", "clave")
);
