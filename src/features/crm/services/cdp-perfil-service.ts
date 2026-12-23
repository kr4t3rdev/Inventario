import type { Prisma } from '@/generated/prisma/client';
import { ActionError } from '@/lib/server-actions/types';

export type CompraCdp = { tenantId: string; clienteId: string; ventaId: string };

/** Solo desde la transacción de confirmación; null conserva el agregado histórico. */
export async function registrarCompraEnPerfil(tx: Prisma.TransactionClient, compra: CompraCdp): Promise<boolean> {
  const { tenantId, clienteId } = compra;
  const claim = await tx.venta.updateMany({ where: {
    ...compra, cdpCompraProcesada: false, deletedAt: null, estado: { in: ['ENTREGADA', 'FACTURADA'] },
  }, data: { cdpCompraProcesada: true } });
  if (claim.count === 0) return false;
  const venta = await tx.venta.findUniqueOrThrow({ where: compra, select: { total: true, costoVentaFecha: true } });
  if (venta.total == null || venta.total < 0 || !venta.costoVentaFecha) {
    throw new ActionError('Venta no válida para CDP', 'VENTA_INVALIDA');
  }
  // UPDATE serializa compras simultáneas; COALESCE inicia contadores legacy sin perder incrementos.
  const afectados = await tx.$executeRaw`UPDATE "Cliente" SET
    "totalComprado" = COALESCE("totalComprado", 0) + ${venta.total},
    "cantidadCompras" = COALESCE("cantidadCompras", 0) + 1,
    "ultimaCompra" = GREATEST("ultimaCompra", ${venta.costoVentaFecha}::timestamptz AT TIME ZONE 'UTC'),
    "updatedAt" = CURRENT_TIMESTAMP AT TIME ZONE 'UTC'
    WHERE "clienteId" = ${clienteId} AND "tenantId" = ${tenantId}`;
  if (afectados !== 1) throw new ActionError('Cliente no encontrado', 'NOT_FOUND');
  return true;
}

/** Solo true booleano representa consentimiento; nulos/ausencias y valores legacy inválidos no lo conceden. */
export function diffConsentimientos(previo: unknown, nuevo: unknown): Array<{ clave: string; antes: boolean; despues: boolean }> {
  const granted = (value: unknown) => new Set(value && typeof value === 'object' && !Array.isArray(value)
    ? Object.entries(value).filter(([, v]) => v === true).map(([k]) => k) : []);
  const antes = granted(previo), despues = granted(nuevo);
  return [...new Set([...antes, ...despues])].sort().filter(k => antes.has(k) !== despues.has(k))
    .map(clave => ({ clave, antes: antes.has(clave), despues: despues.has(clave) }));
}
