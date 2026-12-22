/**
 * @description Tipos y cálculo del costo histórico de venta para el Estado de Resultados.
 *
 *   El costo de venta debe reflejar el costo REAL al momento de la venta, no
 *   el `producto.precioCosto` actual (que puede haber cambiado desde entonces).
 *
 *   El sistema registra la trazabilidad real vía `PurchaseAllocation` (FIFO):
 *   cada `VentaItem` se vincula con su(s) `CompraDocumentoItem` original(es),
 *   y `CompraDocumentoItem.precioUnitario` es el costo histórico de esa compra.
 *
 *   Comportamiento:
 *   - Si el `VentaItem` tiene allocations → usar `cantidad * precioUnitario` de cada compra.
 *   - Si NO tiene allocations (legacy, sin compras registradas, o quantity no cubierta)
 *     → fallback a `producto.precioCosto` actual multiplicado por la cantidad restante.
 *   - Si la venta es legacy (sin `items`) → usar `producto.precioCosto * venta.cantidad`.
 * @module contabilidad/utils/venta-costo
 */

import { Prisma } from '@/generated/prisma/client';

export interface AllocationParaCosto {
  id: string;
  cantidad: number;
  costoUnitarioSnapshot?: number | Prisma.Decimal | null;
  compraDocumentoItem: { precioUnitario: number; compraDocumentoId?: string } | null;
}

export interface VentaItemParaCosto {
  id: string;
  cantidad: number;
  producto: { precioCosto: number } | null;
  allocations: AllocationParaCosto[];
  /** Solo devoluciones REGISTRADAS de la misma empresa. */
  devoluciones?: { cantidad: number }[];
}

export interface VentaParaCosto {
  ventaId: string;
  /** Cantidad legacy a nivel de venta (usada solo si NO hay `items`). */
  cantidad: number;
  producto: { precioCosto: number } | null;
  items: VentaItemParaCosto[];
}

export interface PurchaseTraceEntry {
  compraDocumentoId: string;
  cantidad: number;
  precioUnitario: number;
  total: number;
}

export interface DetalleCostoVenta {
  historical: number;
  estimated: number;
  overAllocatedCost: number;
  purchaseTrace: PurchaseTraceEntry[];
}

/**
 * @description Separa el costo FIFO histórico del fallback basado en el costo actual.
 * @param {VentaParaCosto} venta - Venta con items y asignaciones de compras.
 * @returns {DetalleCostoVenta} Costo histórico verificable y costo estimado.
 */
export function calcularDetalleCostoVenta(venta: VentaParaCosto): DetalleCostoVenta {
  if (!venta.items || venta.items.length === 0) {
    return {
      historical: 0,
      estimated: (venta.producto?.precioCosto ?? 0) * venta.cantidad,
      overAllocatedCost: 0,
      purchaseTrace: [],
    };
  }

  return venta.items.reduce<DetalleCostoVenta>((detail, item) => {
    const allocations = item.allocations ?? [];
    let remainingQuantity = Math.max(0, item.cantidad - (item.devoluciones ?? []).reduce((sum, d) => sum + d.cantidad, 0));
    let historical = 0;
    let overAllocatedCost = 0;
    const trace: PurchaseTraceEntry[] = [];
    for (const allocation of allocations) {
      const usedQuantity = Math.min(Math.max(allocation.cantidad, 0), remainingQuantity);
      const excessQuantity = Math.max(0, allocation.cantidad - usedQuantity);
      const unitCost = allocation.costoUnitarioSnapshot != null
        ? Number(allocation.costoUnitarioSnapshot)
        : allocation.compraDocumentoItem?.precioUnitario ?? 0;
      historical = new Prisma.Decimal(historical).plus(new Prisma.Decimal(unitCost).times(usedQuantity)).toNumber();
      overAllocatedCost = new Prisma.Decimal(overAllocatedCost).plus(new Prisma.Decimal(unitCost).times(excessQuantity)).toNumber();
      remainingQuantity -= usedQuantity;
      if (usedQuantity > 0 && allocation.compraDocumentoItem?.compraDocumentoId) {
        trace.push({
          compraDocumentoId: allocation.compraDocumentoItem.compraDocumentoId,
          cantidad: usedQuantity,
          precioUnitario: unitCost,
          total: new Prisma.Decimal(unitCost).times(usedQuantity).toNumber(),
        });
      }
    }

    return {
      historical: new Prisma.Decimal(detail.historical).plus(historical).toNumber(),
      estimated: new Prisma.Decimal(detail.estimated).plus(new Prisma.Decimal(item.producto?.precioCosto ?? 0).times(remainingQuantity)).toNumber(),
      overAllocatedCost: new Prisma.Decimal(detail.overAllocatedCost).plus(overAllocatedCost).toNumber(),
      purchaseTrace: [...detail.purchaseTrace, ...trace],
    };
  }, { historical: 0, estimated: 0, overAllocatedCost: 0, purchaseTrace: [] });
}

/**
 * @description Suma el costo histórico de venta para un conjunto de ventas.
 *   Usa FIFO allocations cuando existen; cae a `precioCosto` actual como fallback.
 * @param {VentaParaCosto[]} ventas - Ventas con sus items, allocations y precios actuales.
 * @returns {number} Costo total de venta acumulado.
 */
export function calcularCostoVenta(ventas: VentaParaCosto[]): number {
  return ventas.reduce((total, venta) => {
    const detail = calcularDetalleCostoVenta(venta);
    return new Prisma.Decimal(total).plus(detail.historical).plus(detail.estimated).toNumber();
  }, 0);
}
