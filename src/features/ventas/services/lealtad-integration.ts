/** Integración legacy: el ledger resuelve la venta y el total canónico bajo lock. */
import type { Prisma } from '@/generated/prisma';
import { prisma } from '@/lib/prisma';
import { otorgarPuntosPorVenta, type CompraLedger } from '@/features/lealtad/services/lealtad-ledger-service';

/** Usa la misma transacción que confirma la compra; cualquier fallo se propaga. */
export async function acumularPuntosPorCompraTx(tx: Prisma.TransactionClient, data: CompraLedger): Promise<{ puntos: number; motivo: string }> {
  const { puntos, motivo } = await otorgarPuntosPorVenta(tx, data);
  return { puntos, motivo };
}

export async function acumularPuntosPorCompraVenta(params: CompraLedger & {
  /** Se conserva por compatibilidad; no es fuente de verdad. */
  totalCompra: number;
}): Promise<{ puntos: number; motivo: string }> {
  const { clienteId, ventaId, tenantId } = params;
  return prisma.$transaction(async tx => {
    const compra = { clienteId, ventaId, tenantId };
    const { puntos, motivo } = await otorgarPuntosPorVenta(tx, compra, 'consultar');
    return { puntos, motivo };
  });
}
