import type { Prisma } from '@/generated/prisma/client';
import type { ProductionState } from '@/lib/constants/production';

/** Reclama la transición antes de tocar el stock. Si falla un efecto, el estado revierte con él. */
export async function reclamarTransicionProduccion(
  tx: Prisma.TransactionClient,
  id: string,
  tenantId: string,
  desde: ProductionState,
  hasta: ProductionState,
  cantidadSalidaAprobada?: number,
): Promise<boolean> {
  const { count } = await tx.ordenProduccion.updateMany({
    where: { ordenProduccionId: id, tenantId, estado: desde },
    data: { estado: hasta, updatedAt: new Date(), cantidadSalidaAprobada },
  });
  return count === 1;
}
