import { ActionError } from '@/lib/server-actions/types';

export interface ReversionAcumulada {
  puntosOriginales: number;
  netoOriginal: number;
  netoDevueltoAcumulado: number;
  puntosYaRevertidos: number;
}

const invalida = () => new ActionError('Evidencia de reversión inválida', 'LEDGER_CONFLICTO');

/** Delta no negativo sobre evidencia persistida (nunca recalcula el programa actual). */
export function calcularDeltaReversion(input: ReversionAcumulada): number {
  const { puntosOriginales, netoOriginal, netoDevueltoAcumulado, puntosYaRevertidos } = input;
  if (![puntosOriginales, netoOriginal, netoDevueltoAcumulado, puntosYaRevertidos]
    .every(valor => Number.isSafeInteger(valor) && valor >= 0)
    || puntosOriginales > 2147483647 || puntosYaRevertidos > puntosOriginales
    || (netoOriginal === 0 && puntosOriginales !== 0)) throw invalida();
  if (puntosOriginales === 0) return 0;
  const objetivo = Number(BigInt(puntosOriginales) * BigInt(Math.min(netoOriginal, netoDevueltoAcumulado)) / BigInt(netoOriginal));
  if (puntosYaRevertidos > objetivo) throw invalida();
  return objetivo - puntosYaRevertidos;
}
