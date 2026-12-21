-- Prisma applies PostgreSQL migrations inside a transaction, where PostgreSQL
-- rejects CREATE INDEX CONCURRENTLY. Bound lock acquisition so a large existing
-- User table fails and can be retried instead of blocking indefinitely.
SET LOCAL lock_timeout = '10s';
CREATE UNIQUE INDEX "User_id_key" ON "User"("id");

-- Reuse a validated CHECK so PostgreSQL need not rescan User while setting NOT NULL.
ALTER TABLE "User"
  ADD CONSTRAINT "User_id_not_null_check" CHECK ("id" IS NOT NULL) NOT VALID;
ALTER TABLE "User" VALIDATE CONSTRAINT "User_id_not_null_check";
ALTER TABLE "User" ALTER COLUMN "id" SET NOT NULL;
ALTER TABLE "User" DROP CONSTRAINT "User_id_not_null_check";

ALTER TABLE "account"
  ADD CONSTRAINT "account_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "User"("id")
  ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;
ALTER TABLE "account" VALIDATE CONSTRAINT "account_userId_fkey";

ALTER TABLE "session"
  ADD CONSTRAINT "session_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "User"("id")
  ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;
ALTER TABLE "session" VALIDATE CONSTRAINT "session_userId_fkey";
