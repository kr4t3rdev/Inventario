-- Solo se admite un destino sintético. Una entrega real requiere otra migración aprobada.
ALTER TABLE "crm_evento_lealtad_outbox"
  ADD COLUMN "simuladoEn" TIMESTAMP(3),
  ADD COLUMN "destinoSimulado" TEXT,
  ADD CONSTRAINT "crm_outbox_solo_simulacion_check" CHECK (
    ("estado" = 'RETENIDO' AND "simuladoEn" IS NULL AND "destinoSimulado" IS NULL)
    OR
    ("estado" = 'SIMULADO' AND "simuladoEn" IS NOT NULL
      AND "destinoSimulado" IS NOT NULL AND "destinoSimulado" = 'SIMULADOR_LOCAL')
  );
