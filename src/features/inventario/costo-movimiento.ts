import { Prisma } from '@/generated/prisma/client';
import { ActionError } from '@/lib/server-actions/types';

export function costoMovimientoConsistente(cantidad: number, costoUnitario: number, costoTotal: number): boolean {
  return Number.isFinite(costoUnitario) && Number.isFinite(costoTotal) &&
    new Prisma.Decimal(costoUnitario).times(cantidad).eq(costoTotal);
}

/** Divide un valor de escala 4 en dos grupos como máximo, sin perder residuo. */
export function repartirCostoMovimiento(cantidad: number, total: number) {
  const scaled = new Prisma.Decimal(total).times(10000);
  if (!Number.isSafeInteger(cantidad) || cantidad <= 0 || !scaled.isInteger() || scaled.lt(0))
    throw new ActionError('Valor de movimiento inválido', 'COSTO_MOVIMIENTO_INVALIDO');
  const base = scaled.div(cantidad).floor();
  const extra = scaled.minus(base.times(cantidad)).toNumber();
  return [
    ...(cantidad > extra ? [{ cantidad: cantidad - extra, costoUnitario: base.div(10000).toNumber() }] : []),
    ...(extra > 0 ? [{ cantidad: extra, costoUnitario: base.plus(1).div(10000).toNumber() }] : []),
  ];
}
