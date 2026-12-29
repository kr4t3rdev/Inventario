-- Reconcile the two existing Prisma backup models with their missing migration history.
DO $baseline$
DECLARE
  ns text := pg_catalog.current_schema();
  target oid := pg_catalog.current_schema()::pg_catalog.regnamespace;
  present integer;
  actual text[];
BEGIN
  IF ns IS NULL OR ns IN ('pg_catalog', 'information_schema') OR ns LIKE 'pg_temp_%' THEN
    RAISE EXCEPTION 'backup baseline: invalid target schema';
  END IF;
  -- Scope name resolution to this migration schema; pg_temp must not take precedence.
  PERFORM pg_catalog.set_config('search_path', pg_catalog.format('%I, pg_catalog, pg_temp', ns), true);
  SELECT
    (SELECT pg_catalog.count(*) FROM pg_catalog.pg_type WHERE typnamespace = target AND typname IN ('BackupType', 'BackupStatus')) +
    (SELECT pg_catalog.count(*) FROM pg_catalog.pg_class WHERE relnamespace = target AND relname IN ('backup_logs', 'backup_plans'))
  INTO present;
  IF present = 0 THEN
    CREATE TYPE "BackupType" AS ENUM ('full', 'tenant', 'config', 'imported');
    CREATE TYPE "BackupStatus" AS ENUM ('running', 'completed', 'failed', 'pruned', 'deleted');
    CREATE TABLE "backup_logs" (
      "backupLogId" TEXT NOT NULL,
      "type" "BackupType" NOT NULL,
      "tenantId" TEXT,
      "status" "BackupStatus" NOT NULL,
      "fileUrl" TEXT,
      "fileName" TEXT,
      "fileSize" INTEGER,
      "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "completedAt" TIMESTAMP(3),
      "errorMessage" TEXT,
      "createdBy" TEXT NOT NULL,
      "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "backup_logs_pkey" PRIMARY KEY ("backupLogId")
    );
    CREATE TABLE "backup_plans" (
      "backupPlanId" TEXT NOT NULL,
      "type" "BackupType" NOT NULL,
      "tenantId" TEXT,
      "schedule" TEXT NOT NULL,
      "enabled" BOOLEAN NOT NULL DEFAULT true,
      "retention" INTEGER NOT NULL DEFAULT 30,
      "lastRunAt" TIMESTAMP(3),
      "nextRunAt" TIMESTAMP(3),
      "createdBy" TEXT NOT NULL,
      "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updatedAt" TIMESTAMP(3) NOT NULL,
      CONSTRAINT "backup_plans_pkey" PRIMARY KEY ("backupPlanId")
    );
    CREATE INDEX "backup_logs_tenantId_idx" ON "backup_logs"("tenantId");
    CREATE INDEX "backup_logs_status_idx" ON "backup_logs"("status");
    CREATE INDEX "backup_logs_createdAt_idx" ON "backup_logs"("createdAt");
    CREATE INDEX "backup_plans_enabled_nextRunAt_idx" ON "backup_plans"("enabled", "nextRunAt");
    CREATE INDEX "backup_plans_tenantId_idx" ON "backup_plans"("tenantId");
    ALTER TABLE "backup_logs" ADD CONSTRAINT "backup_logs_createdBy_fkey" FOREIGN KEY ("createdBy") REFERENCES "User"("userId") ON DELETE RESTRICT ON UPDATE CASCADE;
    ALTER TABLE "backup_logs" ADD CONSTRAINT "backup_logs_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("tenantId") ON DELETE SET NULL ON UPDATE CASCADE;
    ALTER TABLE "backup_plans" ADD CONSTRAINT "backup_plans_createdBy_fkey" FOREIGN KEY ("createdBy") REFERENCES "User"("userId") ON DELETE RESTRICT ON UPDATE CASCADE;
    ALTER TABLE "backup_plans" ADD CONSTRAINT "backup_plans_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("tenantId") ON DELETE SET NULL ON UPDATE CASCADE;
  ELSIF present <> 4 THEN
    RAISE EXCEPTION 'backup baseline: partial history; manual reconciliation required';
  END IF;

  -- The same fail-closed signature must pass for newly created and preexisting objects.
  IF (SELECT pg_catalog.count(*) FROM pg_catalog.pg_class WHERE relnamespace = target
      AND relname IN ('backup_logs', 'backup_plans') AND relkind = 'r' AND relpersistence = 'p'
      AND NOT relispartition AND NOT relrowsecurity AND NOT relforcerowsecurity) <> 2 OR
     EXISTS (SELECT 1 FROM pg_catalog.pg_inherits WHERE inhrelid IN
       (SELECT oid FROM pg_catalog.pg_class WHERE relnamespace = target AND relname IN ('backup_logs','backup_plans'))
       OR inhparent IN (SELECT oid FROM pg_catalog.pg_class WHERE relnamespace = target AND relname IN ('backup_logs','backup_plans'))) OR
     EXISTS (SELECT 1 FROM pg_catalog.pg_trigger WHERE tgrelid IN
       (SELECT oid FROM pg_catalog.pg_class WHERE relnamespace = target AND relname IN ('backup_logs','backup_plans'))
       AND NOT tgisinternal) THEN
    RAISE EXCEPTION 'backup baseline: incompatible table structure';
  END IF;
  SELECT pg_catalog.array_agg(signature ORDER BY signature) INTO actual FROM (
    SELECT typname || ':' || pg_catalog.string_agg(enumlabel, ',' ORDER BY enumsortorder) AS signature
    FROM pg_catalog.pg_type t JOIN pg_catalog.pg_enum ON enumtypid = t.oid
    WHERE typnamespace = target AND typname IN ('BackupType','BackupStatus') AND typtype = 'e'
    GROUP BY typname
  ) s;
  IF actual IS DISTINCT FROM ARRAY['BackupStatus:running,completed,failed,pruned,deleted','BackupType:full,tenant,config,imported'] THEN
    RAISE EXCEPTION 'backup baseline: incompatible enums';
  END IF;
  SELECT pg_catalog.array_agg(signature ORDER BY signature) INTO actual FROM (
    SELECT c.relname || '.' || a.attname || ':' || pg_catalog.format_type(a.atttypid,a.atttypmod) || ':' ||
      CASE WHEN a.attnotnull THEN 'required' ELSE 'nullable' END || ':' ||
      COALESCE(pg_catalog.pg_get_expr(d.adbin,d.adrelid),'-') || ':' || a.attidentity::text || ':' || a.attgenerated::text || ':' ||
      (a.attcollation = t.typcollation)::text AS signature
    FROM pg_catalog.pg_class c JOIN pg_catalog.pg_attribute a ON a.attrelid = c.oid JOIN pg_catalog.pg_type t ON t.oid = a.atttypid
    LEFT JOIN pg_catalog.pg_attrdef d ON d.adrelid = c.oid AND d.adnum = a.attnum
    WHERE c.relnamespace = target AND c.relname IN ('backup_logs','backup_plans')
      AND a.attnum > 0 AND NOT a.attisdropped
  ) s;
  IF actual IS DISTINCT FROM (SELECT pg_catalog.array_agg(v ORDER BY v) FROM pg_catalog.unnest(ARRAY[
    'backup_logs.backupLogId:text:required:-:::true', 'backup_logs.type:"BackupType":required:-:::true',
    'backup_logs.tenantId:text:nullable:-:::true', 'backup_logs.status:"BackupStatus":required:-:::true',
    'backup_logs.fileUrl:text:nullable:-:::true', 'backup_logs.fileName:text:nullable:-:::true',
    'backup_logs.fileSize:integer:nullable:-:::true', 'backup_logs.startedAt:timestamp(3) without time zone:required:CURRENT_TIMESTAMP:::true',
    'backup_logs.completedAt:timestamp(3) without time zone:nullable:-:::true', 'backup_logs.errorMessage:text:nullable:-:::true',
    'backup_logs.createdBy:text:required:-:::true', 'backup_logs.createdAt:timestamp(3) without time zone:required:CURRENT_TIMESTAMP:::true',
    'backup_plans.backupPlanId:text:required:-:::true', 'backup_plans.type:"BackupType":required:-:::true',
    'backup_plans.tenantId:text:nullable:-:::true', 'backup_plans.schedule:text:required:-:::true',
    'backup_plans.enabled:boolean:required:true:::true', 'backup_plans.retention:integer:required:30:::true',
    'backup_plans.lastRunAt:timestamp(3) without time zone:nullable:-:::true', 'backup_plans.nextRunAt:timestamp(3) without time zone:nullable:-:::true',
    'backup_plans.createdBy:text:required:-:::true', 'backup_plans.createdAt:timestamp(3) without time zone:required:CURRENT_TIMESTAMP:::true',
    'backup_plans.updatedAt:timestamp(3) without time zone:required:-:::true'
  ]) v) THEN
    RAISE EXCEPTION 'backup baseline: incompatible columns';
  END IF;

  SELECT pg_catalog.array_agg(signature ORDER BY signature) INTO actual FROM (
    SELECT c.relname || ':' || con.conname || ':' || con.contype::text || ':' ||
      (SELECT pg_catalog.string_agg(a.attname, ',' ORDER BY k.ord) FROM pg_catalog.unnest(con.conkey) WITH ORDINALITY k(attnum,ord)
       JOIN pg_catalog.pg_attribute a ON a.attrelid = c.oid AND a.attnum = k.attnum) || ':' ||
      CASE WHEN con.contype = 'f' THEN
        COALESCE((SELECT r.relname || ':' || (r.relnamespace = target)::text FROM pg_catalog.pg_class r WHERE r.oid = con.confrelid), '-') || ':' ||
        (SELECT pg_catalog.string_agg(a.attname, ',' ORDER BY k.ord) FROM pg_catalog.unnest(con.confkey) WITH ORDINALITY k(attnum,ord)
         JOIN pg_catalog.pg_attribute a ON a.attrelid = con.confrelid AND a.attnum = k.attnum) || ':' ||
        con.confupdtype::text || ':' || con.confdeltype::text || ':' || con.confmatchtype::text
      ELSE '-' END || ':' || con.convalidated::text || ':' || con.condeferrable::text || ':' || con.condeferred::text AS signature
    FROM pg_catalog.pg_constraint con JOIN pg_catalog.pg_class c ON c.oid = con.conrelid
    WHERE c.relnamespace = target AND c.relname IN ('backup_logs','backup_plans')
  ) s;
  IF actual IS DISTINCT FROM (SELECT pg_catalog.array_agg(v ORDER BY v) FROM pg_catalog.unnest(ARRAY[
    'backup_logs:backup_logs_pkey:p:backupLogId:-:true:false:false',
    'backup_logs:backup_logs_createdBy_fkey:f:createdBy:User:true:userId:c:r:s:true:false:false',
    'backup_logs:backup_logs_tenantId_fkey:f:tenantId:tenants:true:tenantId:c:n:s:true:false:false',
    'backup_plans:backup_plans_pkey:p:backupPlanId:-:true:false:false',
    'backup_plans:backup_plans_createdBy_fkey:f:createdBy:User:true:userId:c:r:s:true:false:false',
    'backup_plans:backup_plans_tenantId_fkey:f:tenantId:tenants:true:tenantId:c:n:s:true:false:false'
  ]) v) THEN
    RAISE EXCEPTION 'backup baseline: incompatible constraints';
  END IF;

  SELECT pg_catalog.array_agg(signature ORDER BY signature) INTO actual FROM (
    SELECT c.relname || ':' || idx.relname || ':' ||
      (SELECT pg_catalog.string_agg(a.attname, ',' ORDER BY k.ord) FROM pg_catalog.unnest(i.indkey::smallint[]) WITH ORDINALITY k(attnum,ord)
       JOIN pg_catalog.pg_attribute a ON a.attrelid = c.oid AND a.attnum = k.attnum) || ':' ||
      i.indisunique::text || ':' || i.indisprimary::text || ':' || am.amname || ':' ||
      (i.indisvalid AND i.indisready AND i.indislive AND i.indpred IS NULL AND i.indexprs IS NULL
       AND i.indnatts = i.indnkeyatts AND NOT i.indnullsnotdistinct
       AND NOT EXISTS (SELECT 1 FROM pg_catalog.unnest(i.indoption::smallint[]) opt WHERE opt <> 0)
       AND NOT EXISTS (SELECT 1 FROM pg_catalog.unnest(i.indclass::oid[]) cls JOIN pg_catalog.pg_opclass oc ON oc.oid = cls WHERE NOT oc.opcdefault)
       AND NOT EXISTS (SELECT 1 FROM pg_catalog.generate_subscripts(i.indkey::smallint[],1) k(pos)
         JOIN pg_catalog.pg_attribute a ON a.attrelid = c.oid AND a.attnum = (i.indkey::smallint[])[k.pos]
         WHERE a.attcollation <> (i.indcollation::oid[])[k.pos]))::text AS signature
    FROM pg_catalog.pg_index i JOIN pg_catalog.pg_class c ON c.oid = i.indrelid
      JOIN pg_catalog.pg_class idx ON idx.oid = i.indexrelid JOIN pg_catalog.pg_am am ON am.oid = idx.relam
    WHERE c.relnamespace = target AND c.relname IN ('backup_logs','backup_plans')
  ) s;
  IF actual IS DISTINCT FROM (SELECT pg_catalog.array_agg(v ORDER BY v) FROM pg_catalog.unnest(ARRAY[
    'backup_logs:backup_logs_pkey:backupLogId:true:true:btree:true',
    'backup_logs:backup_logs_tenantId_idx:tenantId:false:false:btree:true',
    'backup_logs:backup_logs_status_idx:status:false:false:btree:true',
    'backup_logs:backup_logs_createdAt_idx:createdAt:false:false:btree:true',
    'backup_plans:backup_plans_pkey:backupPlanId:true:true:btree:true',
    'backup_plans:backup_plans_enabled_nextRunAt_idx:enabled,nextRunAt:false:false:btree:true',
    'backup_plans:backup_plans_tenantId_idx:tenantId:false:false:btree:true'
  ]) v) THEN
    RAISE EXCEPTION 'backup baseline: incompatible indexes';
  END IF;
END;
$baseline$;
