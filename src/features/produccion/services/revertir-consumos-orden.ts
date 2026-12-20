import type { Prisma } from '@/generated/prisma/client';
import { getMovimientosDeOrigen, revertirMovimientoKardex } from '@/features/inventario/movimientos';
import { upsertStockUbicacion } from '@/lib/services/stock-ubicacion-service';
import { ActionError } from '@/lib/server-actions/types';

export const CONSUMO_PRODUCCION_NO_VERIFICABLE = 'CONSUMO_PRODUCCION_NO_VERIFICABLE';

/** Revierte existencias y Kardex usando la reserva registrada, nunca la receta actual. */
export async function revertirConsumosOrden(
  tx: Prisma.TransactionClient,
  orden: { tenantId: string; id: string; userId: string; cantidadSalidaAprobada: number | null },
) {
  const origen = { tenantId: orden.tenantId, tipoOrigen: 'PRODUCCION' as const, origenId: orden.id };
  const consumos = (await getMovimientosDeOrigen(tx, origen))
    .filter((mov) => mov.secuencia.startsWith('ING-') && mov.cantidad < 0);
  // Las órdenes antiguas pueden haber reservado inventario sin Kardex.
  // No se puede inferir el saldo original ni su ubicación desde una receta mutable.
  if (consumos.length === 0 && orden.cantidadSalidaAprobada == null) {
    throw new ActionError(
      'No se pudo verificar el consumo original. Concilia el inventario antes de cancelar esta orden.',
      CONSUMO_PRODUCCION_NO_VERIFICABLE,
    );
  }
  for (const mov of consumos) {
    if (mov.tipoUbicacion !== 'almacen' && mov.tipoUbicacion !== 'punto_venta') {
      throw new ActionError('La ubicación del consumo original no es válida.', CONSUMO_PRODUCCION_NO_VERIFICABLE);
    }
    await upsertStockUbicacion(tx, {
      tenantId: orden.tenantId, productoId: mov.productoId,
      tipoUbicacion: mov.tipoUbicacion, ubicacionId: mov.ubicacionId,
      ubicacionHijaId: mov.ubicacionHijaId, modo: 'increment', delta: -mov.cantidad,
    });
    await revertirMovimientoKardex(tx, { ...mov, ...origen, creadoPorId: orden.userId, createdAt: undefined });
  }
}
