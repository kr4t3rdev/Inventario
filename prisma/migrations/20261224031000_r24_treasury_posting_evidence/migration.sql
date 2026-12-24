-- New source evidence only; historical records are deliberately unchanged.
ALTER TABLE "AjusteBancario" ADD COLUMN "formalPostingEvidence" JSONB;
ALTER TABLE "InyeccionCapital" ADD COLUMN "formalPostingEvidence" JSONB;
