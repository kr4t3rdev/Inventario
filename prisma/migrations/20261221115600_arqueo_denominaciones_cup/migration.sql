-- Restaura la paridad con las denominaciones CUP ya declaradas en ArqueoCaja.
ALTER TABLE "arqueos_caja"
    ADD COLUMN IF NOT EXISTS "billetes10Cup" INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS "billetes5Cup" INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS "billetes1Cup" INTEGER NOT NULL DEFAULT 0;
