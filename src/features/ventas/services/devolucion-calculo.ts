import { ActionError } from '@/lib/server-actions';

/**
 * @description Motor puro de devoluciones de venta (DNC): sin I/O ni Prisma.
 * Todo el dinero en centavos enteros (Int), coherente con el mundo Venta.
 */

export interface ItemVentaMin {
  id: string;
  cantidad: number;
  precioUnitario: number;
  total: number;
}

export interface DevolucionPreviaMin {
  ventaItemId: string;
  cantidad: number;
}

export interface SeleccionItem {
  ventaItemId: string;
  cantidad: number;
}

export interface ItemDevolucionCalculado {
  ventaItemId: string;
  cantidad: number;
  precioUnitario: number;
  total: number;
}

export interface MontosDevolucion {
  items: ItemDevolucionCalculado[];
  subtotal: number;
  descuento: number;
  total: number;
}

export type PreferenciaFinanciera = 'SALDO_FAVOR' | 'REEMBOLSO_EFECTIVO';

export interface TratamientoFinanciero {
  aplicadoCxc: number;
  saldoFavor: number;
  reembolso: number;
}

/**
 * @description Calcula cuánto queda por devolver de cada ítem de la venta.
 * @param {Array} itemsVenta - Ítems vendidos ({ id, cantidad }).
 * @param {Array} devolucionesPrevias - Líneas aplanadas de devoluciones REGISTRADAS.
 * @returns {Map<string, number>} Disponible por ventaItemId (nunca negativo).
 */
export function calcularDisponibles(
  itemsVenta: readonly { id: string; cantidad: number }[],
  devolucionesPrevias: readonly DevolucionPreviaMin[],
): Map<string, number> {
  const yaDevuelto = new Map<string, number>();
  for (const d of devolucionesPrevias) {
    yaDevuelto.set(d.ventaItemId, (yaDevuelto.get(d.ventaItemId) ?? 0) + d.cantidad);
  }
  const disponibles = new Map<string, number>();
  for (const item of itemsVenta) {
    disponibles.set(item.id, Math.max(0, item.cantidad - (yaDevuelto.get(item.id) ?? 0)));
  }
  return disponibles;
}

/**
 * @description Valida la selección y calcula subtotal, prorrateo de descuento
 * acumulado (floor, cap por subtotal y por descuento pendiente) y total.
 * @param {object} params - Ítems de la venta, descuentos y selección a devolver.
 * @returns {MontosDevolucion} Montos calculados de la devolución.
 * @throws {ActionError} CANTIDAD_EXCEDIDA si supera lo disponible;
 * ITEM_NO_PERTENECE si el ítem no es de la venta; VALIDATION_ERROR si cantidad ≤ 0.
 */
export function calcularMontosDevolucion(params: {
  itemsVenta: readonly ItemVentaMin[];
  descuentoVenta: number;
  descuentoYaDevuelto: number;
  devolucionesPrevias: readonly DevolucionPreviaMin[];
  seleccion: readonly SeleccionItem[];
}): MontosDevolucion {
  const { itemsVenta, descuentoVenta, descuentoYaDevuelto, devolucionesPrevias, seleccion } =
    params;

  const porId = new Map(itemsVenta.map((i) => [i.id, i]));
  const disponibles = calcularDisponibles(
    itemsVenta.map((i) => ({ id: i.id, cantidad: i.cantidad })),
    devolucionesPrevias,
  );

  // Consolidar ítems repetidos en la selección antes de validar.
  const consolidada = new Map<string, number>();
  for (const sel of seleccion) {
    consolidada.set(sel.ventaItemId, (consolidada.get(sel.ventaItemId) ?? 0) + sel.cantidad);
  }

  if (consolidada.size === 0) {
    throw new ActionError('Seleccione al menos un ítem a devolver', 'VALIDATION_ERROR');
  }

  const items: ItemDevolucionCalculado[] = [];
  for (const [ventaItemId, cantidad] of consolidada) {
    if (!Number.isInteger(cantidad)) {
      throw new ActionError('La cantidad a devolver debe ser un entero', 'VALIDATION_ERROR');
    }
    const ventaItem = porId.get(ventaItemId);
    if (!ventaItem) {
      throw new ActionError(
        `El ítem ${ventaItemId} no pertenece a la venta.`,
        'ITEM_NO_PERTENECE',
      );
    }
    if (cantidad <= 0) {
      throw new ActionError('La cantidad a devolver debe ser mayor a 0', 'VALIDATION_ERROR');
    }
    const disponible = disponibles.get(ventaItemId) ?? 0;
    if (cantidad > disponible) {
      throw new ActionError(
        `No se puede devolver ${cantidad}; disponible: ${disponible}.`,
        'CANTIDAD_EXCEDIDA',
      );
    }
    items.push({
      ventaItemId,
      cantidad,
      precioUnitario: ventaItem.precioUnitario,
      total: cantidad * ventaItem.precioUnitario,
    });
  }

  const subtotal = items.reduce((sum, i) => sum + i.total, 0);

  // Prorratea sobre todo lo devuelto, no sobre cada línea o cada petición
  // por separado. Así el último parcial absorbe los centavos de redondeo.
  const bruto = itemsVenta.reduce((sum, i) => sum + i.total, 0);
  const brutoPrevio = itemsVenta.reduce(
    (sum, item) => sum + (item.cantidad - (disponibles.get(item.id) ?? 0)) * item.precioUnitario,
    0,
  );
  const descuentoOriginal = Math.max(0, Math.min(descuentoVenta, bruto));
  const brutoAcumulado = Math.min(bruto, brutoPrevio + subtotal);
  // Int × Int puede exceder la precisión de Number aunque los importes no.
  const objetivo = bruto > 0
    ? Number(BigInt(descuentoOriginal) * BigInt(brutoAcumulado) / BigInt(bruto))
    : 0;
  const descuentoRestante = Math.max(0, descuentoOriginal - descuentoYaDevuelto);
  const descuento = Math.min(subtotal, descuentoRestante, Math.max(0, objetivo - descuentoYaDevuelto));
  const total = subtotal - descuento;

  return { items, subtotal, descuento, total };
}

/**
 * @description Cascada financiera de la devolución: primero reduce la CxC
 * pendiente de la venta; el excedente va a saldo a favor o a reembolso en
 * efectivo (con permiso y turno abierto).
 * @param {object} params - Total a devolver, saldo CxC, preferencia y contexto.
 * @returns {TratamientoFinanciero} Destino de cada centavo (suma == total).
 * @throws {ActionError} FORBIDDEN sin permiso de reembolso;
 * REEMBOLSO_SIN_TURNO sin turno abierto para reembolsar.
 */
export function resolverTratamientoFinanciero(params: {
  total: number;
  saldoCxc: number;
  preferencia: PreferenciaFinanciera;
  hayTurnoAbierto: boolean;
  puedeReembolsar: boolean;
  hayCliente: boolean;
}): TratamientoFinanciero {
  const { total, saldoCxc, preferencia, hayTurnoAbierto, puedeReembolsar, hayCliente } =
    params;

  if (preferencia === 'REEMBOLSO_EFECTIVO') {
    if (!puedeReembolsar) {
      throw new ActionError(
        'No tienes permisos para reembolsar en efectivo.',
        'FORBIDDEN',
      );
    }
    if (!hayTurnoAbierto) {
      throw new ActionError(
        'El reembolso en efectivo requiere un turno abierto en el punto de venta. Usa saldo a favor o abre un turno.',
        'REEMBOLSO_SIN_TURNO',
      );
    }
  }

  const aplicadoCxc = Math.min(total, Math.max(saldoCxc, 0));
  const excedente = total - aplicadoCxc;

  // El saldo a favor necesita cliente (el anticipo es por cliente). Sin él, la
  // única salida posible del excedente es el reembolso en efectivo.
  if (preferencia === 'SALDO_FAVOR' && excedente > 0 && !hayCliente) {
    throw new ActionError(
      'La venta no tiene cliente: no se puede crear un saldo a favor. Seleccione reembolso en efectivo.',
      'CLIENTE_REQUERIDO',
    );
  }

  const reembolso = preferencia === 'REEMBOLSO_EFECTIVO' ? excedente : 0;
  const saldoFavor = excedente - reembolso;

  return { aplicadoCxc, saldoFavor, reembolso };
}
