-- New payments use an idempotency key; legacy rows retain NULL.
ALTER TABLE "PagoDeuda" ADD COLUMN "idempotencyKey" TEXT, ADD COLUMN "payloadFingerprint" TEXT;
CREATE UNIQUE INDEX "PagoDeuda_tenantId_idempotencyKey_key" ON "PagoDeuda"("tenantId", "idempotencyKey");
