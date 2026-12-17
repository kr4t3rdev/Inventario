import { ActionError } from '@/lib/server-actions';
import type { FacturarVentaInput } from '@/features/ventas/schemas';

interface Cobro extends FacturarVentaInput {
  montoRecibidoEfectivo?: number | null;
  cuponCodigo?: string | null;
}

/**
 * @description Valida el pago contra el neto resuelto y determina la conciliación.
 * @param {Cobro} pago - Importes en centavos y condición de pago.
 * @param {number} total - Neto de la venta confirmada.
 * @param {boolean} factura - Indica si se emite factura con cliente.
 * @returns Vencimiento, deuda y clase de tesorería aplicables.
 */
export function resolverCobroConfirmado(pago: Cobro, total: number, factura: boolean) {
  const vencimiento = pago.tipoVencimiento ?? (pago.fechaVencimiento ? 'fecha' : 'contra_pago');
  const facturaPositiva = factura && total > 0;
  const facturaPendiente = facturaPositiva && vencimiento !== 'contra_pago';
  const montos = {
    EFECTIVO: pago.montoEfectivo ?? 0,
    TARJETA: pago.montoTarjeta ?? 0,
    TRANSFERENCIA: pago.montoTransferencia ?? 0,
    CREDITO: pago.montoCredito ?? 0,
  };
  const suma = Object.values(montos).reduce((a, b) => a + b, 0);
  const metodo = pago.metodoPago;
  const creditoImplicito = metodo === 'CREDITO' && pago.montoCredito == null &&
    pago.montoEfectivo == null && pago.montoTarjeta == null && pago.montoTransferencia == null;
  const coincide = metodo == null
    ? suma === 0 && (total === 0 || facturaPendiente)
    : creditoImplicito || (suma === total && (metodo === 'MIXTO' || montos[metodo] === suma));
  const credito = metodo === 'CREDITO' || montos.CREDITO > 0;
  const recibido = pago.montoRecibidoEfectivo ?? 0;
  const caja = montos.EFECTIVO > 0;
  const banco = montos.TARJETA > 0 || montos.TRANSFERENCIA > 0;
  if (!coincide || (facturaPendiente && metodo != null && metodo !== 'CREDITO') ||
      (credito && (!factura || (total > 0 && !facturaPendiente))) ||
      recibido > 2147483647 || (recibido > 0 && !caja && !(metodo === 'EFECTIVO' && total === 0))) {
    throw new ActionError('El método o los importes del cobro no coinciden con el total de la venta.',
      pago.cuponCodigo ? 'CUPON_TOTAL_INCONSISTENTE' : 'COBRO_INCONSISTENTE');
  }
  if (facturaPositiva && caja && banco) {
    throw new ActionError('La factura no admite combinar caja y banco en una sola conciliación.',
      'COBRO_MIXTO_NO_CONFIGURADO');
  }
  const claseTesoreria = !facturaPositiva || facturaPendiente ? undefined
    : caja ? 'caja' as const : 'banco' as const;
  return { facturaPositiva, facturaPendiente, vencimiento, claseTesoreria };
}
