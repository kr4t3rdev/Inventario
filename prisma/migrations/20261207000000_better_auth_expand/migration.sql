-- Expand auth storage without replacing legacy sessions or credentials yet.
-- User.id stays nullable until the backfill migration has populated every row.
ALTER TABLE "User"
  ADD COLUMN "id" TEXT,
  ADD COLUMN "emailVerified" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE "account" (
  "id" TEXT NOT NULL,
  "accountId" TEXT NOT NULL,
  "providerId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "accessToken" TEXT,
  "refreshToken" TEXT,
  "idToken" TEXT,
  "accessTokenExpiresAt" TIMESTAMP(3),
  "refreshTokenExpiresAt" TIMESTAMP(3),
  "scope" TEXT,
  "password" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "account_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "session" (
  "id" TEXT NOT NULL,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "token" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  "ipAddress" TEXT,
  "userAgent" TEXT,
  "userId" TEXT NOT NULL,
  "mobileRefreshTokenHash" TEXT,
  CONSTRAINT "session_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "verification" (
  "id" TEXT NOT NULL,
  "identifier" TEXT NOT NULL,
  "value" TEXT NOT NULL,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "verification_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "account_userId_idx" ON "account"("userId");
CREATE UNIQUE INDEX "account_providerId_accountId_key"
  ON "account"("providerId", "accountId");
CREATE UNIQUE INDEX "session_token_key" ON "session"("token");
CREATE UNIQUE INDEX "session_mobileRefreshTokenHash_key"
  ON "session"("mobileRefreshTokenHash");
CREATE INDEX "session_userId_idx" ON "session"("userId");
CREATE INDEX "verification_identifier_idx" ON "verification"("identifier");

-- Keep legacy User.userId as the stable identity used by all existing relations.
CREATE FUNCTION sync_better_auth_user_identity() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW."id" := NEW."userId";
  RETURN NEW;
END;
$$;

CREATE TRIGGER "User_better_auth_identity"
BEFORE INSERT OR UPDATE ON "User"
FOR EACH ROW EXECUTE FUNCTION sync_better_auth_user_identity();

-- Bridge legacy emailVerifiedAt writes and Better Auth emailVerified writes.
CREATE FUNCTION sync_better_auth_email_verification() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW."emailVerifiedAt" IS NOT NULL THEN
      NEW."emailVerified" := true;
    END IF;
    IF NEW."emailVerified" THEN
      NEW."emailVerifiedAt" := COALESCE(NEW."emailVerifiedAt", CURRENT_TIMESTAMP);
    END IF;
  ELSIF NEW."emailVerifiedAt" IS DISTINCT FROM OLD."emailVerifiedAt" THEN
    NEW."emailVerified" := NEW."emailVerifiedAt" IS NOT NULL;
  ELSIF NEW."emailVerified" IS DISTINCT FROM OLD."emailVerified" THEN
    NEW."emailVerifiedAt" := CASE
      WHEN NEW."emailVerified" THEN COALESCE(OLD."emailVerifiedAt", CURRENT_TIMESTAMP)
      ELSE NULL
    END;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "User_better_auth_email_verification"
BEFORE INSERT OR UPDATE OF "emailVerified", "emailVerifiedAt" ON "User"
FOR EACH ROW EXECUTE FUNCTION sync_better_auth_email_verification();

-- Mirror credential hashes during the mixed-version rollout and rollback window.
CREATE FUNCTION sync_legacy_user_password_to_account() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."password" IS NULL THEN
    RETURN NEW;
  END IF;

  INSERT INTO "account" (
    "id", "accountId", "providerId", "userId", "password", "createdAt", "updatedAt"
  ) VALUES (
    'legacy-credential-' || NEW."userId", NEW."userId", 'credential', NEW."userId",
    NEW."password", CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
  )
  ON CONFLICT ("providerId", "accountId") DO UPDATE
    SET "password" = EXCLUDED."password", "updatedAt" = CURRENT_TIMESTAMP
    WHERE "account"."password" IS DISTINCT FROM EXCLUDED."password";
  RETURN NEW;
END;
$$;

CREATE TRIGGER "User_better_auth_credential_sync"
AFTER INSERT OR UPDATE OF "password" ON "User"
FOR EACH ROW EXECUTE FUNCTION sync_legacy_user_password_to_account();

CREATE FUNCTION sync_account_password_to_legacy_user() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."providerId" = 'credential' AND NEW."password" IS NOT NULL THEN
    UPDATE "User"
       SET "password" = NEW."password"
     WHERE "userId" = NEW."userId"
       AND "password" IS DISTINCT FROM NEW."password";
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "Account_better_auth_credential_sync"
AFTER INSERT OR UPDATE OF "password" ON "account"
FOR EACH ROW EXECUTE FUNCTION sync_account_password_to_legacy_user();
