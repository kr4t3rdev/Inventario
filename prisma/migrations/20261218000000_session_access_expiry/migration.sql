-- Las sesiones anteriores conservan la renovación, pero no un acceso de 30 días.
ALTER TABLE "session" ADD COLUMN "accessExpiresAt" TIMESTAMP(3);
UPDATE "session"
SET "accessExpiresAt" = LEAST("expiresAt", "updatedAt" + INTERVAL '15 minutes')
WHERE "accessExpiresAt" IS NULL;
