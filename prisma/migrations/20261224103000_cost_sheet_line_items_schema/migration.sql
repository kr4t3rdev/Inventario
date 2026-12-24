-- Reconcile the existing Prisma JSON contract without rewriting legacy notes.
ALTER TABLE "ProductoCostSheetTemplate"
  ADD COLUMN IF NOT EXISTS "lineItems" JSONB NOT NULL DEFAULT '[]'::jsonb;

-- A manually-created incompatible column requires review, not data coercion.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'ProductoCostSheetTemplate'
      AND column_name = 'lineItems'
      AND data_type = 'jsonb'
      AND is_nullable = 'NO'
      AND column_default = '''[]''::jsonb'
  ) THEN
    RAISE EXCEPTION 'ProductoCostSheetTemplate.lineItems incompatible with the Prisma JSON contract';
  END IF;
END $$;
