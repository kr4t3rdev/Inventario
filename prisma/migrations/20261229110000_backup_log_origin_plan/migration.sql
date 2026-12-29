-- Preserve legacy logs without inferring their originating plan.
ALTER TABLE "backup_logs" ADD COLUMN "originPlanId" TEXT;
