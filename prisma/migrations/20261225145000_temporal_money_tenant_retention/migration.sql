-- Preserve protected documentary evidence and block definitive tenant deletion.
-- No row update, deletion, cascade, automatic expiry, export or restoration.
-- Existing orphan evidence must be reviewed; do not repair it implicitly.
ALTER TABLE "temporal_document_money_snapshots" ADD CONSTRAINT "temporal_money_tenant_fk"
  FOREIGN KEY ("tenantId") REFERENCES "tenants" ("tenantId")
  ON DELETE RESTRICT ON UPDATE RESTRICT;
