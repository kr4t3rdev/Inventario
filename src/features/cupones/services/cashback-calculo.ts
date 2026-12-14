export interface CashbackInput {
  lineas: readonly { cantidad: number; precioUnitario: number; elegible: boolean }[];
  descuentoVenta: number;
  porcentaje: number;
  usoMaximo: number | null;
  monedaVenta: string;
  monedaCanje: string | null;
  puntosMinimos: number;
  valorCanjeCentavos: number;
}
export interface BeneficioCashback {
  moneda: string;
  porcentajeBps: number;
  baseElegibleCentavos: number;
  recompensaCentavos: number;
  puntos: number;
  puntosMinimos: number;
  valorCanjeCentavos: number;
  lineas: { indice: number; cantidad: number; baseElegibleCentavos: number }[];
}
const MAX_INT = 2147483647;
const entero = (n: number) => Number.isSafeInteger(n) && n >= 0 && n <= MAX_INT;

/** Orden canónico de entrada: el residuo del descuento pasa a la última línea.
 * Todos los importes son centavos enteros; el porcentaje se representa en bps.
 */
export function calcularCashback(input: CashbackInput): BeneficioCashback | null {
  const { lineas, descuentoVenta, porcentaje, usoMaximo, monedaVenta, monedaCanje, puntosMinimos, valorCanjeCentavos } = input;
  const pct = /^([0-9]{1,3})(?:\.([0-9]{1,2}))?$/.exec(String(porcentaje));
  if (!pct || !/^[A-Z]{3}$/.test(monedaVenta) || monedaVenta !== monedaCanje
    || !entero(descuentoVenta) || (usoMaximo != null && !entero(usoMaximo))
    || !entero(puntosMinimos) || puntosMinimos === 0 || !entero(valorCanjeCentavos) || valorCanjeCentavos === 0
    || lineas.length === 0 || lineas.some(l => !entero(l.cantidad) || l.cantidad === 0
      || !entero(l.precioUnitario) || typeof l.elegible !== 'boolean')) return null;
  const porcentajeBps = Number(pct[1]) * 100 + Number((pct[2] ?? '').padEnd(2, '0'));
  if (porcentajeBps <= 0 || porcentajeBps > 10000) return null;
  const brutos = lineas.map(l => BigInt(l.cantidad) * BigInt(l.precioUnitario));
  const bruto = brutos.reduce((suma, l) => suma + l, BigInt(0));
  if (bruto <= BigInt(0) || bruto > BigInt(MAX_INT) || BigInt(descuentoVenta) > bruto) return null;

  let brutoAcumulado = BigInt(0), descuentoAcumulado = BigInt(0), base = BigInt(0);
  const elegibles: BeneficioCashback['lineas'] = [];
  for (const [indice, linea] of lineas.entries()) {
    brutoAcumulado += brutos[indice];
    const objetivo = BigInt(descuentoVenta) * brutoAcumulado / bruto;
    const neto = brutos[indice] - (objetivo - descuentoAcumulado);
    descuentoAcumulado = objetivo;
    if (linea.elegible && neto > BigInt(0)) {
      base += neto;
      elegibles.push({ indice, cantidad: linea.cantidad, baseElegibleCentavos: Number(neto) });
    }
  }
  let recompensa = base * BigInt(porcentajeBps) / BigInt(10000);
  if (usoMaximo != null && recompensa > BigInt(usoMaximo)) recompensa = BigInt(usoMaximo);
  const puntos = recompensa * BigInt(puntosMinimos) / BigInt(valorCanjeCentavos);
  if (puntos <= BigInt(0) || puntos > BigInt(MAX_INT)) return null;
  return { moneda: monedaVenta, porcentajeBps, baseElegibleCentavos: Number(base),
    recompensaCentavos: Number(recompensa), puntos: Number(puntos), puntosMinimos, valorCanjeCentavos,
    lineas: elegibles };
}
