-- NULL conserva la huella de un reverso cuyo movimiento original no se puede demostrar.
ALTER TABLE "EvidenciaReversoBancario" ALTER COLUMN "montoOriginalFirmado" DROP NOT NULL;
