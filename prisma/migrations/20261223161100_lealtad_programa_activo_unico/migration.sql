-- Fail closed if historical tenants already have multiple active programs.
-- Do not silently choose a canonical program or modify existing profiles.
CREATE UNIQUE INDEX "ProgramaLealtad_tenant_activo_unico"
  ON "ProgramaLealtad" ("tenantId") WHERE "activo" = true;
