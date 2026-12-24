import { ActionError } from '@/lib/server-actions';

type PurchaseLayer = {
  compraDocumentoItemId: string;
  productoId: string;
  cantidad: number;
  compraDocumento: { moneda: string };
};

/** The operational inventory report is CUP-valued; no nominal cross-currency sum. */
export function assertInventoryValuationInCup(
  layers: PurchaseLayer[], allocations: Map<string, number>, stock: Map<string, number>,
): void {
  if (layers.some((layer) =>
    (stock.get(layer.productoId) ?? 0) > 0 &&
    layer.cantidad > (allocations.get(layer.compraDocumentoItemId) ?? 0) &&
    layer.compraDocumento.moneda.trim().toUpperCase() !== 'CUP')) {
    throw new ActionError(
      'Valorización no disponible: hay existencias en moneda de origen sin costo completo verificable en CUP.',
      'VALORIZACION_MONEDA_NO_VERIFICABLE',
    );
  }
}
