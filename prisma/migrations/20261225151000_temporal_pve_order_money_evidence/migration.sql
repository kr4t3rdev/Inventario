-- Separate pending-order evidence. No backfill or SALE/FX event.
CREATE TABLE "temporal_order_money_evidence" (
  "evidenceId" TEXT NOT NULL PRIMARY KEY,
  "tenantId" TEXT NOT NULL, "orderId" TEXT NOT NULL, "contractVersion" INTEGER NOT NULL, "revision" INTEGER NOT NULL,
  "source" TEXT NOT NULL, "sourceRecordedAt" TIMESTAMP(3) NOT NULL, "capturedAt" TIMESTAMP(3) NOT NULL,
  "originalCurrency" TEXT NOT NULL, "originalScale" INTEGER NOT NULL,
  "totalMinor" DECIMAL(38,0) NOT NULL, "merchandiseSubtotalMinor" DECIMAL(38,0) NOT NULL,
  "combinedDiscountMinor" DECIMAL(38,0) NOT NULL, "taxMinor" DECIMAL(38,0) NOT NULL, "transportMinor" DECIMAL(38,0) NOT NULL,
  "lineFingerprint" TEXT NOT NULL, "evidenceFingerprint" TEXT NOT NULL,
  "supersedesId" TEXT, "supersedesRevision" INTEGER, "supersedesRecordedAt" TIMESTAMP(3),
  CONSTRAINT "temporal_order_money_identity" CHECK (
    length(btrim("tenantId")) > 0 AND length(btrim("orderId")) > 0 AND "contractVersion" = 1
    AND "capturedAt" >= "sourceRecordedAt" AND "lineFingerprint" ~ '^[0-9a-f]{64}$'
    AND "evidenceFingerprint" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "temporal_order_money_revision" CHECK (
    ("revision" = 1 AND "source" = 'PVE_DIRECT_ORDER_CREATE_V1' AND "supersedesId" IS NULL
      AND "supersedesRevision" IS NULL AND "supersedesRecordedAt" IS NULL)
    OR ("revision" > 1 AND "source" = 'PVE_DIRECT_ORDER_DISCOUNT_EDIT_V1' AND "supersedesId" IS NOT NULL
      AND "supersedesRevision" IS NOT NULL AND "supersedesRevision" = "revision" - 1
      AND "supersedesRecordedAt" IS NOT NULL AND "supersedesRecordedAt" <= "sourceRecordedAt")),
  CONSTRAINT "temporal_order_money_amounts" CHECK (
    "originalCurrency" = 'CUP' AND "originalScale" = 2 AND "taxMinor" = 0
    AND "totalMinor" BETWEEN 0 AND 2147483647 AND "merchandiseSubtotalMinor" BETWEEN 0 AND 2147483647
    AND "combinedDiscountMinor" BETWEEN 0 AND "merchandiseSubtotalMinor" AND "transportMinor" BETWEEN 0 AND 2147483647
    AND "merchandiseSubtotalMinor" - "combinedDiscountMinor" + "transportMinor" = "totalMinor")
);
CREATE UNIQUE INDEX "temporal_order_money_revision_uq" ON "temporal_order_money_evidence" ("tenantId","orderId","revision");
CREATE UNIQUE INDEX "temporal_order_money_parent_uq" ON "temporal_order_money_evidence" ("tenantId","orderId","evidenceId","revision","sourceRecordedAt");
CREATE UNIQUE INDEX "temporal_order_money_evidence_uq" ON "temporal_order_money_evidence" ("tenantId","orderId","evidenceFingerprint");
ALTER TABLE "temporal_order_money_evidence" ADD CONSTRAINT "temporal_order_money_tenant_fk"
  FOREIGN KEY ("tenantId") REFERENCES "tenants" ("tenantId") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "temporal_order_money_evidence" ADD CONSTRAINT "temporal_order_money_previous_fk"
  FOREIGN KEY ("tenantId","orderId","supersedesId","supersedesRevision","supersedesRecordedAt")
  REFERENCES "temporal_order_money_evidence" ("tenantId","orderId","evidenceId","revision","sourceRecordedAt")
  ON DELETE RESTRICT ON UPDATE RESTRICT;
-- Same append-only policy as monetary sale snapshots; no change to existing trigger/table.
CREATE TRIGGER temporal_order_money_no_update_delete BEFORE UPDATE OR DELETE ON "temporal_order_money_evidence"
  FOR EACH ROW EXECUTE FUNCTION temporal_money_reject_mutation();
CREATE TRIGGER temporal_order_money_no_truncate BEFORE TRUNCATE ON "temporal_order_money_evidence"
  FOR EACH STATEMENT EXECUTE FUNCTION temporal_money_reject_mutation();
