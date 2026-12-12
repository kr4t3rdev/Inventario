/** Integración legacy: el ledger resuelve la venta y el total canónico bajo lock. */
import { prisma } from '@/lib/prisma';
import { otorgarPuntosPorVenta } from '@/features/lealtad/services/lealtad-ledger-service';

export async function acumularPuntosPorCompraVenta(params: {
  clienteId: string;
  ventaId: string;
  /** Se conserva por compatibilidad; no es fuente de verdad. */
  totalCompra: number;
  tenantId: string;
}): Promise<{ puntos: number; motivo: string }> {
  const { clienteId, ventaId, tenantId } = params;
  return prisma.$transaction(async (tx) => {
    const { puntos, motivo, totalCompra } = await otorgarPuntosPorVenta(tx, { clienteId, ventaId, tenantId });
    // Preservar comportamiento CDP legacy hasta separarlo en L03.
    if (motivo === 'OK') await tx.cliente.update({
      where: { clienteId, tenantId },
      data: { ultimaCompra: new Date(), totalComprado: { increment: totalCompra }, cantidadCompras: { increment: 1 } },
    });
    return { puntos, motivo };
  });
}
