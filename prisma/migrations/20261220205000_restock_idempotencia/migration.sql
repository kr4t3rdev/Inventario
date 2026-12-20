CREATE TABLE "RestockIdempotencia" (
    "tenantId" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "payloadHash" TEXT NOT NULL,
    "resultado" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "RestockIdempotencia_pkey" PRIMARY KEY ("tenantId", "idempotencyKey"),
    CONSTRAINT "RestockIdempotencia_tenantId_fkey" FOREIGN KEY ("tenantId")
        REFERENCES "tenants"("tenantId") ON DELETE CASCADE ON UPDATE CASCADE
);
