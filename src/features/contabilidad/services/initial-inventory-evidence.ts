import { createHash } from 'node:crypto';

import { Prisma } from '@/generated/prisma/client';

/**
 * @description Calcula un hash estable para evidencia JSON plana sin depender
 * del orden en que PostgreSQL devuelva las claves de jsonb.
 * @param evidence - Evidencia serializable de la fuente inicial.
 * @returns Hash SHA-256 de la representación canónica.
 */
export function hashInitialInventoryEvidence(evidence: Record<string, unknown>): string {
  const canonical = Object.fromEntries(
    Object.entries(evidence).sort(([left], [right]) => (
      left < right ? -1 : left > right ? 1 : 0
    )),
  );
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

interface InitialInventoryEvidenceIdentity {
  cantidad: number;
  costoUnitario: Prisma.Decimal | number;
  moneda: string;
  fechaCorte: Date;
  montoFuncional: Prisma.Decimal | number;
  monedaFuncional: string;
  evidencia: Prisma.JsonValue;
  evidenciaHash: string;
}

/**
 * @description Verifica el hash y los campos esenciales de la evidencia de
 * una fuente de inventario inicial antes de reutilizarla en FIFO.
 * @param source - Fuente inicial persistida con su evidencia de costo.
 * @returns Verdadero cuando la evidencia coincide con los datos persistidos.
 */
export function isInitialInventoryEvidenceValid(source: InitialInventoryEvidenceIdentity): boolean {
	if (!Number.isFinite(source.fechaCorte.getTime()) || !source.evidencia || typeof source.evidencia !== "object" ||
		Array.isArray(source.evidencia)) return false;
	const evidence = source.evidencia as Record<string, unknown>;
	const hash = hashInitialInventoryEvidence(evidence);
	return hash === source.evidenciaHash &&
		evidence.version === "1" &&
		evidence.source === "INICIALIZACION_CONTABLE" &&
		evidence.fechaCorte === source.fechaCorte.toISOString().slice(0, 10) &&
		evidence.monedaOriginal === source.moneda.trim().toUpperCase() &&
		evidence.monedaFuncional === source.monedaFuncional.trim().toUpperCase() &&
		evidence.cantidad === String(source.cantidad) &&
		evidence.costoUnitario === new Prisma.Decimal(source.costoUnitario).toString() &&
		evidence.montoFuncional === new Prisma.Decimal(source.montoFuncional).toFixed(4);
}
