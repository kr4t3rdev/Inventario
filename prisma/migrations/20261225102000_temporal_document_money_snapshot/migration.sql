-- Additive QA documentary evidence only. No tenant/document FK until retention
-- is approved; no changes to existing business rows or lifecycle operations.
CREATE TABLE "temporal_document_money_snapshots" (
  "snapshotId" TEXT NOT NULL PRIMARY KEY,
  "tenantId" TEXT NOT NULL, "kind" TEXT NOT NULL, "documentId" TEXT NOT NULL, "saleId" TEXT NOT NULL,
  "contractVersion" INTEGER NOT NULL, "revision" INTEGER NOT NULL,
  "supersedesId" TEXT, "supersedesRevision" INTEGER,
  "documentEffectiveAt" TIMESTAMP(3) NOT NULL, "capturedAt" TIMESTAMP(3) NOT NULL, "sourceRecordedAt" TIMESTAMP(3),
  "source" TEXT NOT NULL, "sourceRef" TEXT, "scope" TEXT NOT NULL,
  "originalStatus" TEXT NOT NULL, "originalReason" TEXT, "originalCurrency" TEXT, "originalScale" INTEGER,
  "totalMinor" DECIMAL(38,0),
  "componentsStatus" TEXT NOT NULL, "componentsReason" TEXT,
  "merchandiseSubtotalMinor" DECIMAL(38,0), "merchandiseNetMinor" DECIMAL(38,0),
  "combinedDiscountMinor" DECIMAL(38,0), "taxMinor" DECIMAL(38,0), "transportMinor" DECIMAL(38,0), "otherNetMinor" DECIMAL(38,0),
  "fxStatus" TEXT NOT NULL, "fxReason" TEXT, "functionalCurrency" TEXT, "functionalScale" INTEGER, "fxBasis" TEXT,
  "rateDecimal" DECIMAL(65,30), "rateNumerator" DECIMAL(65,0), "rateDenominator" DECIMAL(65,0),
  "rateEffectiveAt" TIMESTAMP(3), "rateRecordedAt" TIMESTAMP(3), "rateSourceRef" TEXT,
  "evidenceFingerprint" TEXT NOT NULL,
  CONSTRAINT "temporal_money_identity" CHECK (
    length(btrim("tenantId")) > 0 AND length(btrim("documentId")) > 0 AND length(btrim("saleId")) > 0
    AND "kind" IN ('SALE','RETURN') AND ("kind" <> 'SALE' OR "documentId" = "saleId")
    AND "contractVersion" > 0 AND "capturedAt" >= "documentEffectiveAt"
    AND ("sourceRecordedAt" IS NULL OR "sourceRecordedAt" <= "capturedAt")
    AND "evidenceFingerprint" ~ '^[0-9a-f]{64}$'
    AND "scope" IN ('PRODUCT_ONLY','MIXED','UNVERIFIED')
    AND "source" IN ('WRITER_DOCUMENT_SNAPSHOT_V1','HISTORICAL_VERSIONED_DOCUMENT_EVIDENCE_V1',
                     'LEGACY_RETURN_EXPLICIT_MINOR_V1','UNRESOLVED','CONFLICT')
  ),
  CONSTRAINT "temporal_money_revision" CHECK (
    ("revision" = 1 AND "supersedesId" IS NULL AND "supersedesRevision" IS NULL)
    OR ("revision" > 1 AND "supersedesId" IS NOT NULL AND "supersedesRevision" = "revision" - 1 AND "supersedesRevision" IS NOT NULL)
  ),
  CONSTRAINT "temporal_money_original" CHECK (
    ("originalStatus" = 'ACCREDITED' AND "originalReason" IS NULL
      AND "source" IN ('WRITER_DOCUMENT_SNAPSHOT_V1','HISTORICAL_VERSIONED_DOCUMENT_EVIDENCE_V1','LEGACY_RETURN_EXPLICIT_MINOR_V1')
      AND "sourceRef" IS NOT NULL AND length(btrim("sourceRef")) > 0 AND "sourceRecordedAt" IS NOT NULL
      AND "originalCurrency" IS NOT NULL AND length(btrim("originalCurrency")) > 0
      AND "originalScale" IS NOT NULL AND "originalScale" BETWEEN 0 AND 18
      AND "totalMinor" IS NOT NULL AND "totalMinor" >= 0
      AND ("source" <> 'LEGACY_RETURN_EXPLICIT_MINOR_V1' OR ("kind" = 'RETURN' AND "originalScale" = 2)))
    OR ("originalStatus" IN ('NOT_AVAILABLE','CONFLICT') AND "originalReason" IS NOT NULL
      AND "originalCurrency" IS NULL AND "originalScale" IS NULL AND "totalMinor" IS NULL)
  ),
  CONSTRAINT "temporal_money_components" CHECK (
    ("componentsStatus" = 'ACCREDITED' AND "componentsReason" IS NULL AND "originalStatus" = 'ACCREDITED'
      AND "kind" = 'SALE' AND "scope" IN ('PRODUCT_ONLY','MIXED')
      AND "merchandiseSubtotalMinor" IS NOT NULL AND "merchandiseSubtotalMinor" >= 0
      AND "merchandiseNetMinor" IS NOT NULL AND "merchandiseNetMinor" >= 0
      AND "combinedDiscountMinor" IS NOT NULL AND "combinedDiscountMinor" >= 0
      AND "taxMinor" IS NOT NULL AND "taxMinor" >= 0 AND "transportMinor" IS NOT NULL AND "transportMinor" >= 0
      AND "otherNetMinor" IS NOT NULL AND "otherNetMinor" >= 0
      AND "merchandiseNetMinor" + "taxMinor" + "transportMinor" + "otherNetMinor" = "totalMinor"
      AND ("scope" <> 'PRODUCT_ONLY' OR ("otherNetMinor" = 0 AND "merchandiseSubtotalMinor" - "combinedDiscountMinor" = "merchandiseNetMinor")))
    OR ("componentsStatus" IN ('NOT_AVAILABLE','CONFLICT') AND "componentsReason" IS NOT NULL
      AND "merchandiseSubtotalMinor" IS NULL AND "merchandiseNetMinor" IS NULL AND "combinedDiscountMinor" IS NULL
      AND "taxMinor" IS NULL AND "transportMinor" IS NULL AND "otherNetMinor" IS NULL)
  ),
  CONSTRAINT "temporal_money_fx" CHECK (
    ("fxStatus" = 'ACCREDITED' AND "fxReason" IS NULL AND "originalStatus" = 'ACCREDITED'
      AND "functionalCurrency" IS NOT NULL AND length(btrim("functionalCurrency")) > 0
      AND "functionalScale" IS NOT NULL AND "functionalScale" = 4 AND "fxBasis" IS NOT NULL
      AND (("fxBasis" = 'SAME_CURRENCY' AND "functionalCurrency" = "originalCurrency"
        AND "rateDecimal" IS NULL AND "rateNumerator" IS NULL AND "rateDenominator" IS NULL
        AND "rateEffectiveAt" IS NULL AND "rateRecordedAt" IS NULL AND "rateSourceRef" IS NULL)
      OR ("fxBasis" = 'DOCUMENTARY_RATE' AND "functionalCurrency" <> "originalCurrency"
        AND "rateDecimal" IS NOT NULL AND "rateDecimal" > 0
        AND "rateNumerator" IS NOT NULL AND "rateNumerator" > 0 AND "rateDenominator" IS NOT NULL AND "rateDenominator" > 0
        AND "rateDecimal" * "rateDenominator" = "rateNumerator"
        AND "rateEffectiveAt" IS NOT NULL AND "rateEffectiveAt" <= "documentEffectiveAt"
        AND "rateRecordedAt" IS NOT NULL AND "rateRecordedAt" <= "documentEffectiveAt"
        AND "rateSourceRef" IS NOT NULL AND length(btrim("rateSourceRef")) > 0)))
    OR ("fxStatus" IN ('NOT_AVAILABLE','CONFLICT') AND "fxReason" IS NOT NULL
      AND (("functionalCurrency" IS NULL AND "functionalScale" IS NULL)
        OR ("functionalCurrency" IS NOT NULL AND length(btrim("functionalCurrency")) > 0
            AND "functionalScale" IS NOT NULL AND "functionalScale" = 4))
      AND "fxBasis" IS NULL AND "rateDecimal" IS NULL AND "rateNumerator" IS NULL AND "rateDenominator" IS NULL
      AND "rateEffectiveAt" IS NULL AND "rateRecordedAt" IS NULL AND "rateSourceRef" IS NULL)
  )
);

CREATE UNIQUE INDEX "temporal_money_revision_uq" ON "temporal_document_money_snapshots" ("tenantId","kind","documentId","revision");
CREATE UNIQUE INDEX "temporal_money_parent_uq" ON "temporal_document_money_snapshots" ("tenantId","kind","documentId","snapshotId","revision");
CREATE UNIQUE INDEX "temporal_money_evidence_uq" ON "temporal_document_money_snapshots" ("tenantId","kind","documentId","evidenceFingerprint");
CREATE INDEX "temporal_money_date_idx" ON "temporal_document_money_snapshots" ("tenantId","documentEffectiveAt");

ALTER TABLE "temporal_document_money_snapshots" ADD CONSTRAINT "temporal_money_previous_fk"
  FOREIGN KEY ("tenantId","kind","documentId","supersedesId","supersedesRevision")
  REFERENCES "temporal_document_money_snapshots" ("tenantId","kind","documentId","snapshotId","revision")
  ON DELETE RESTRICT ON UPDATE RESTRICT;

-- Append-only for ordinary writes, including TRUNCATE of this new QA table.
CREATE FUNCTION temporal_money_reject_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Temporal monetary snapshot is append-only';
END;
$$;
CREATE TRIGGER temporal_money_no_update_delete BEFORE UPDATE OR DELETE ON "temporal_document_money_snapshots"
  FOR EACH ROW EXECUTE FUNCTION temporal_money_reject_mutation();
CREATE TRIGGER temporal_money_no_truncate BEFORE TRUNCATE ON "temporal_document_money_snapshots"
  FOR EACH STATEMENT EXECUTE FUNCTION temporal_money_reject_mutation();
