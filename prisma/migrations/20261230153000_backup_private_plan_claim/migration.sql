-- A crash or ambiguous write retains this claim for reconciliation.
ALTER TABLE "backup_plans"
  ADD COLUMN "privateClaimId" TEXT,
  ADD COLUMN "privateClaimedAt" TIMESTAMP(3),
  ADD CONSTRAINT "backup_plans_private_claim_complete" CHECK (
    ("privateClaimId" IS NULL AND "privateClaimedAt" IS NULL)
    OR ("privateClaimId" IS NOT NULL AND "privateClaimedAt" IS NOT NULL
        AND "privateClaimId" ~ '^[A-Za-z0-9_-]{1,80}$'
        AND "type" = 'full' AND "tenantId" IS NULL)
  );
