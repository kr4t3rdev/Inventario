CREATE INDEX CONCURRENTLY "AuditLog_entidad_entidadId_createdAt_idx"
ON "AuditLog" ("entidad", "entidadId", "createdAt");
