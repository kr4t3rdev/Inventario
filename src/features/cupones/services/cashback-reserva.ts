import type { BeneficioCashback } from './cashback-calculo';

export type CashbackReserva = Omit<BeneficioCashback, 'lineas'> & {
  programaId: string;
  lineas: { ventaItemId: string; cantidadOriginal: number; baseElegibleCentavos: number }[];
};
type ItemVendido = { id: string; cantidad: number; total: number };

const positivo = (n: number) => Number.isSafeInteger(n) && n > 0 && n <= 2147483647;

export function cashbackSnapshotValido(snapshot: CashbackReserva, items: readonly ItemVendido[]): boolean {
  const { programaId, moneda, porcentajeBps, baseElegibleCentavos, recompensaCentavos,
    puntos, puntosMinimos, valorCanjeCentavos, lineas } = snapshot;
  if (!programaId || !/^[A-Z]{3}$/.test(moneda) || porcentajeBps > 10000 ||
    ![porcentajeBps, baseElegibleCentavos, recompensaCentavos, puntos, puntosMinimos, valorCanjeCentavos].every(positivo) ||
    !lineas.length || BigInt(recompensaCentavos) > BigInt(baseElegibleCentavos) * BigInt(porcentajeBps) / BigInt(10000) ||
    BigInt(puntos) !== BigInt(recompensaCentavos) * BigInt(puntosMinimos) / BigInt(valorCanjeCentavos)) return false;
  const ventas = new Map(items.map(item => [item.id, item]));
  const vistos = new Set<string>();
  let suma = BigInt(0);
  for (const linea of lineas) {
    const item = ventas.get(linea.ventaItemId);
    if (!item || vistos.has(linea.ventaItemId) || !positivo(linea.cantidadOriginal) ||
      !positivo(linea.baseElegibleCentavos) || item.cantidad !== linea.cantidadOriginal ||
      linea.baseElegibleCentavos > item.total) return false;
    vistos.add(linea.ventaItemId);
    suma += BigInt(linea.baseElegibleCentavos);
  }
  return suma === BigInt(baseElegibleCentavos);
}

export function coincideCashback(a: CashbackReserva | null, b: CashbackReserva | null): boolean {
  if (!a || !b) return a === b;
  const campos = ['programaId', 'moneda', 'porcentajeBps', 'baseElegibleCentavos', 'recompensaCentavos',
    'puntos', 'puntosMinimos', 'valorCanjeCentavos'] as const;
  if (!campos.every(c => a[c] === b[c]) || a.lineas.length !== b.lineas.length) return false;
  const mapa = new Map(b.lineas.map(l => [l.ventaItemId, l]));
  return mapa.size === b.lineas.length && new Set(a.lineas.map(l => l.ventaItemId)).size === a.lineas.length &&
    a.lineas.every(l => {
      const otra = mapa.get(l.ventaItemId);
      return otra?.cantidadOriginal === l.cantidadOriginal && otra.baseElegibleCentavos === l.baseElegibleCentavos;
    });
}
