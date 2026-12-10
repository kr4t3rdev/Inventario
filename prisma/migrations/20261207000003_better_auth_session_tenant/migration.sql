-- Preserve the selected tenant across Mobile v1 refresh calls, whose public
-- request body intentionally has no tenant field.
ALTER TABLE "session" ADD COLUMN "activeTenantId" TEXT;
