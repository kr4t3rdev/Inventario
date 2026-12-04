BEGIN;

-- Prevent new writes from crossing the capture boundary.
LOCK TABLE "CuentaBancaria" IN SHARE ROW EXCLUSIVE MODE;

INSERT INTO "auditoria_escrituras_bancarias" (
    "tenantId", "cuentaId", "operacion", "transaccion", "registradaAt",
    "saldoDespues", "monedaDespues", "cuentaMayorDespues"
)
SELECT cuenta."tenantId", cuenta."cuentaId", 'ANCLA', pg_current_xact_id()::text,
       statement_timestamp(), cuenta."saldo", cuenta."moneda", cuenta."cuentaContableInicialId"
FROM "CuentaBancaria" AS cuenta
WHERE NOT EXISTS (
    SELECT 1 FROM "auditoria_escrituras_bancarias" AS evidencia
    WHERE evidencia."tenantId" = cuenta."tenantId"
      AND evidencia."cuentaId" = cuenta."cuentaId"
      AND evidencia."operacion" IN ('INSERT', 'ANCLA')
);

COMMIT;
