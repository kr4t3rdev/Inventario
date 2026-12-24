-- Align the historical table with the existing Prisma model. Never infer a
-- company for pre-existing unowned records: those require explicit review.
BEGIN;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'CierreContable' AND column_name = 'tenantId'
  ) THEN
    IF EXISTS (SELECT 1 FROM "CierreContable") THEN
      RAISE EXCEPTION 'CierreContable contains historical rows without documented company ownership';
    END IF;
    ALTER TABLE "CierreContable" ADD COLUMN "tenantId" TEXT NOT NULL;
  ELSIF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'CierreContable' AND column_name = 'tenantId'
      AND data_type = 'text' AND column_default IS NULL
  ) THEN
    RAISE EXCEPTION 'CierreContable.tenantId incompatible with the Prisma model';
  END IF;

  IF EXISTS (SELECT 1 FROM "CierreContable" WHERE "tenantId" IS NULL) THEN
    RAISE EXCEPTION 'CierreContable contains historical rows without documented company ownership';
  END IF;
  ALTER TABLE "CierreContable" ALTER COLUMN "tenantId" SET NOT NULL;
END $$;

CREATE INDEX IF NOT EXISTS "CierreContable_tenantId_idx" ON "CierreContable"("tenantId");

DO $$
DECLARE
  owner_column SMALLINT;
  tenant_key SMALLINT;
BEGIN
  SELECT attnum INTO STRICT owner_column FROM pg_attribute
    WHERE attrelid = '"CierreContable"'::regclass AND attname = 'tenantId' AND NOT attisdropped;
  SELECT attnum INTO STRICT tenant_key FROM pg_attribute
    WHERE attrelid = '"tenants"'::regclass AND attname = 'tenantId' AND NOT attisdropped;

  IF NOT EXISTS (
    SELECT 1 FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
    JOIN pg_am a ON a.oid = c.relam
    WHERE i.indexrelid = '"CierreContable_tenantId_idx"'::regclass
      AND i.indrelid = '"CierreContable"'::regclass
      AND i.indisvalid AND i.indisready AND NOT i.indisunique
      AND i.indnatts = 1 AND i.indnkeyatts = 1 AND i.indkey[0] = owner_column
      AND i.indpred IS NULL AND i.indexprs IS NULL AND a.amname = 'btree'
  ) THEN
    RAISE EXCEPTION 'CierreContable tenant index incompatible with the Prisma model';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = '"CierreContable"'::regclass AND conname = 'CierreContable_tenantId_fkey'
  ) THEN
    ALTER TABLE "CierreContable" ADD CONSTRAINT "CierreContable_tenantId_fkey"
      FOREIGN KEY ("tenantId") REFERENCES "tenants"("tenantId") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = '"CierreContable"'::regclass AND conname = 'CierreContable_tenantId_fkey'
      AND contype = 'f' AND confrelid = '"tenants"'::regclass
      AND conkey = ARRAY[owner_column] AND confkey = ARRAY[tenant_key]
      AND confdeltype = 'r' AND confupdtype = 'c' AND convalidated
  ) THEN
    RAISE EXCEPTION 'CierreContable tenant relation incompatible with the Prisma model';
  END IF;
END $$;

COMMIT;
