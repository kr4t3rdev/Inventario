-- Historical logs have no invented readback evidence; no defaults or backfill.
ALTER TABLE "backup_logs"
  ADD COLUMN "privateObjectKey" TEXT,
  ADD COLUMN "privateFormat" TEXT,
  ADD COLUMN "privateCiphertextBytes" INTEGER,
  ADD COLUMN "privateCiphertextSha256" TEXT,
  ADD COLUMN "privateReadbackAt" TIMESTAMP(3),
  ADD CONSTRAINT "backup_logs_privateObjectKey_key" UNIQUE ("privateObjectKey"),
  -- Initial private receipt contract: global full archives only, never a restore certificate.
  ADD CONSTRAINT "backup_logs_private_readback_receipt_check" CHECK (
  (
    "privateObjectKey" IS NULL AND "privateFormat" IS NULL AND
    "privateCiphertextBytes" IS NULL AND "privateCiphertextSha256" IS NULL AND "privateReadbackAt" IS NULL AND
    ("fileUrl" IS NULL OR "fileUrl" NOT LIKE 'app-backups/v1/%')
  ) OR (
    "privateObjectKey" IS NOT NULL AND "privateFormat" IS NOT NULL AND
    "privateCiphertextBytes" IS NOT NULL AND "privateCiphertextSha256" IS NOT NULL AND
    "privateReadbackAt" IS NOT NULL AND "fileUrl" IS NOT NULL AND "fileName" IS NOT NULL AND
    "fileSize" IS NOT NULL AND "completedAt" IS NOT NULL AND
    "type" = 'full' AND "tenantId" IS NULL AND "status" = 'completed' AND
    "backupLogId" ~ '^[A-Za-z0-9_-]{1,80}$' AND
    "privateObjectKey" = 'app-backups/v1/global/' || "backupLogId" || '.age' AND
    "privateFormat" = 'age-v1' AND "privateCiphertextBytes" BETWEEN 1 AND 68157440 AND
    char_length("privateCiphertextSha256") = 64 AND "privateCiphertextSha256" ~ '^[a-f0-9]{64}$' AND
    "fileUrl" = "privateObjectKey" AND "fileName" = "backupLogId" || '.age' AND
    "fileSize" = "privateCiphertextBytes" AND "privateReadbackAt" >= "startedAt" AND
    "privateReadbackAt" <= "completedAt"
  )
);
