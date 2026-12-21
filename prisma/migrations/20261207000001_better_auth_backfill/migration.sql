-- Backfill stable Better Auth identities and legacy credential accounts.
UPDATE "User"
   SET "id" = "userId",
       "emailVerified" = ("emailVerifiedAt" IS NOT NULL);

INSERT INTO "account" (
  "id", "accountId", "providerId", "userId", "password", "createdAt", "updatedAt"
)
SELECT
  'legacy-credential-' || "userId",
  "userId",
  'credential',
  "userId",
  "password",
  CURRENT_TIMESTAMP,
  CURRENT_TIMESTAMP
FROM "User"
ON CONFLICT ("providerId", "accountId") DO UPDATE
  SET "password" = EXCLUDED."password", "updatedAt" = CURRENT_TIMESTAMP
  WHERE "account"."password" IS DISTINCT FROM EXCLUDED."password";
