import { Prisma } from '@/generated/prisma/client';

interface CalcularPrecioCostoCompraInput {
  stockAntes: number
  precioCostoActual: number
  cantidadCompra: number
  costoUnitario: number
}

type MetodoCostoCompra = 'PRIMERA_COMPRA' | 'PONDERADO'

interface CalcularPrecioCostoCompraResult {
  precioCostoNuevo: number
  metodoCosto: MetodoCostoCompra
}

/**
 * @description Calcula el nuevo precio de costo del producto al registrar una compra.
 * @param {CalcularPrecioCostoCompraInput} input - Datos de stock/costo previos y de la compra.
 * @returns {CalcularPrecioCostoCompraResult} Nuevo precio de costo y método aplicado.
 */
export function calcularPrecioCostoCompra(
  input: CalcularPrecioCostoCompraInput
): CalcularPrecioCostoCompraResult {
  const { stockAntes, precioCostoActual, cantidadCompra, costoUnitario } = input

  if (!Number.isFinite(cantidadCompra) || cantidadCompra <= 0) {
    throw new Error('INVALID_CANTIDAD_COMPRA')
  }

  if (!Number.isFinite(costoUnitario) || costoUnitario <= 0) {
    throw new Error('INVALID_COSTO_UNITARIO')
  }

  if (stockAntes <= 0) {
    return {
      precioCostoNuevo: new Prisma.Decimal(costoUnitario).toDecimalPlaces(4).toNumber(),
      metodoCosto: 'PRIMERA_COMPRA'
    }
  }

  const valorInventarioAnterior = new Prisma.Decimal(precioCostoActual).times(stockAntes)
  const valorCompraNueva = new Prisma.Decimal(costoUnitario).times(cantidadCompra)
  const stockTotal = stockAntes + cantidadCompra

  if (!Number.isFinite(stockTotal) || stockTotal <= 0) {
    throw new Error('INVALID_STOCK_TOTAL')
  }

  const precioCostoNuevo = valorInventarioAnterior.plus(valorCompraNueva).div(stockTotal).toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP).toNumber()
  if (!Number.isFinite(precioCostoNuevo) || precioCostoNuevo <= 0) {
    throw new Error('INVALID_PRECIO_COSTO_RESULT')
  }

  return {
    precioCostoNuevo,
    metodoCosto: 'PONDERADO'
  }
}
