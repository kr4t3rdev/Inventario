-- New redemptions persist their original response; legacy records remain NULL.
ALTER TABLE "HistorialPuntos"
  ADD COLUMN "canjeValorCentavos" INTEGER,
  ADD COLUMN "canjePuntosRestantes" INTEGER;
