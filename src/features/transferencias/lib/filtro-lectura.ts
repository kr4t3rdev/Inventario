import type { Prisma } from '@/generated/prisma/client';

/** Excluye relaciones históricas ajenas o ambiguas antes de paginar y contar. */
export function filtroLecturaTraslados(tenantId: string): Prisma.TransferenciaWhereInput {
  return {
    tenantId,
    deletedAt: null,
    producto: { tenantId },
    AND: [
      { OR: [
        { origenId: { not: null }, puntoDeVentaOrigenId: null, origen: { tenantId } },
        { origenId: null, puntoDeVentaOrigenId: { not: null }, puntoDeVentaOrigen: { tenantId } },
      ] },
      { OR: [
        { destinoId: { not: null }, puntoDeVentaDestinoId: null, destino: { tenantId } },
        { destinoId: null, puntoDeVentaDestinoId: { not: null }, puntoDeVentaDestino: { tenantId } },
      ] },
    ],
  };
}
