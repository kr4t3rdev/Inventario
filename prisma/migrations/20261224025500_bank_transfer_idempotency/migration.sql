-- Historical transfers remain unchanged; new writers require a stable request key.
ALTER TABLE "TransferenciaBancaria"
    ADD COLUMN "idempotencyKey" VARCHAR(64),
    ADD COLUMN "payloadFingerprint" VARCHAR(64);

CREATE UNIQUE INDEX "TransferenciaBancaria_tenantId_idempotencyKey_key"
    ON "TransferenciaBancaria"("tenantId", "idempotencyKey");
