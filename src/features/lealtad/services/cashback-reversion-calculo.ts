import { ActionError } from '@/lib/server-actions/types';

export type LineaCashbackHistorica = { ventaItemId: string; cantidadOriginal: number; baseElegibleCentavos: number };
type LineaDevuelta = { ventaItemId: string; cantidad: number };
const invalida = () => new ActionError('Evidencia de reversión inválida', 'LEDGER_CONFLICTO');
const positivo = (n: number) => Number.isSafeInteger(n) && n > 0 && n <= 2147483647;

/** Cada línea devuelve su base histórica, no el valor monetario de la nota de crédito. */
export function baseCashbackDevuelta(lineas: readonly LineaCashbackHistorica[], devueltas: readonly LineaDevuelta[]): number {
  const historicas = new Map(lineas.map(l => [l.ventaItemId, l]));
  if (!lineas.length || historicas.size !== lineas.length || lineas.some(l => !l.ventaItemId ||
    !positivo(l.cantidadOriginal) || !positivo(l.baseElegibleCentavos))) throw invalida();
  const cantidades = new Map<string, bigint>();
  for (const linea of devueltas) {
    if (!positivo(linea.cantidad)) throw invalida();
    const historica = historicas.get(linea.ventaItemId);
    if (!historica) continue;
    const cantidad = (cantidades.get(linea.ventaItemId) ?? BigInt(0)) + BigInt(linea.cantidad);
    if (cantidad > BigInt(historica.cantidadOriginal)) throw invalida();
    cantidades.set(linea.ventaItemId, cantidad);
  }
  let base = BigInt(0);
  for (const [id, cantidad] of cantidades) {
    const linea = historicas.get(id)!;
    base += BigInt(linea.baseElegibleCentavos) * cantidad / BigInt(linea.cantidadOriginal);
  }
  if (base > BigInt(2147483647)) throw invalida();
  return Number(base);
}
