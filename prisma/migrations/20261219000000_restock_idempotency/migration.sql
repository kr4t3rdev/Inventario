CREATE TABLE "restock_idempotencias" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "payloadHash" TEXT NOT NULL,
    "resultado" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "restock_idempotencias_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "restock_idempotencias_tenantId_idempotencyKey_key"
ON "restock_idempotencias"("tenantId", "idempotencyKey");

CREATE INDEX "restock_idempotencias_tenantId_createdAt_idx"
ON "restock_idempotencias"("tenantId", "createdAt");

ALTER TABLE "restock_idempotencias"
ADD CONSTRAINT "restock_idempotencias_tenantId_fkey"
FOREIGN KEY ("tenantId") REFERENCES "tenants"("tenantId")
ON DELETE RESTRICT ON UPDATE CASCADE;
