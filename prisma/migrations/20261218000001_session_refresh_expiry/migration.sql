-- Preserve existing refresh credentials without moving their original deadline.
ALTER TABLE "session" ADD COLUMN "refreshExpiresAt" TIMESTAMP(3);

UPDATE "session"
SET "refreshExpiresAt" = "expiresAt"
WHERE "mobileRefreshTokenHash" IS NOT NULL;
