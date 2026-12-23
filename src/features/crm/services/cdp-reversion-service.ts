import type { Prisma } from '@/generated/prisma/client';
import { ActionError } from '@/lib/server-actions/types';
import { lockClienteLedger } from '@/features/lealtad/services/lealtad-ledger-service';
import type { ReversionCompra } from '@/features/lealtad/services/reversion-ledger';

const conflicto = () => new ActionError('Evidencia de reversión CDP inválida', 'CDP_CONFLICTO');

/** Solo en la transacción fiscal; nunca infiere que una compra legacy fue contabilizada. */
export async function revertirCompraEnPerfil(tx: Prisma.TransactionClient, input: ReversionCompra): Promise<boolean> {
  const { tenantId, ventaId } = input;
  const locked = await tx.$queryRaw<Array<{ ventaId: string }>>`
    SELECT "ventaId" FROM "Venta" WHERE "ventaId" = ${ventaId} AND "tenantId" = ${tenantId} FOR UPDATE`;
  if (locked.length !== 1) throw conflicto();
  const venta = await tx.venta.findUniqueOrThrow({ where: { tenantId, ventaId }, select: {
    clienteId: true, total: true, estado: true, deletedAt: true, costoVentaFecha: true,
    cdpCompraProcesada: true, cdpImporteRevertido: true, cdpFrecuenciaRevertida: true,
  } });
  if (venta.cdpCompraProcesada !== true) return false;
  const { clienteId, total, costoVentaFecha } = venta;
  if (!clienteId || total == null || total < 0 || !costoVentaFecha || venta.cdpImporteRevertido > total) throw conflicto();
  let acumulado: number;
  let completa: boolean;
  if (input.origen === 'ANULACION') {
    if (venta.estado !== 'ANULADA' || !venta.deletedAt) throw conflicto();
    acumulado = total;
    completa = true;
  } else {
    if (venta.deletedAt || !['ENTREGADA', 'FACTURADA'].includes(venta.estado)) throw conflicto();
    const where = { tenantId, ventaId, estado: 'REGISTRADA' as const };
    if (!await tx.devolucionVenta.findFirst({ where: { ...where, devolucionId: input.devolucionId }, select: { devolucionId: true } })) throw conflicto();
    const suma = await tx.devolucionVenta.aggregate({ where, _sum: { total: true } });
    acumulado = Math.min(total, suma._sum.total ?? 0);
    // Una compra sin neto o con transporte retenido se agota al devolver todas sus líneas.
    const vendidos = await tx.ventaItem.findMany({ where: { ventaId, venta: { tenantId } }, select: { id: true, cantidad: true } });
    const devueltos = await tx.devolucionVentaItem.groupBy({ by: ['ventaItemId'], where: { devolucion: where }, _sum: { cantidad: true } });
    const cantidades = new Map(devueltos.map(d => [d.ventaItemId, d._sum.cantidad ?? 0]));
    completa = (total > 0 && acumulado === total) ||
      (vendidos.length > 0 && vendidos.every(i => (cantidades.get(i.id) ?? 0) === i.cantidad));
  }
  if (acumulado < venta.cdpImporteRevertido) throw conflicto();
  const delta = acumulado - venta.cdpImporteRevertido;
  const quitarFrecuencia = completa && !venta.cdpFrecuenciaRevertida;
  if (!delta && !quitarFrecuencia) return false;
  await lockClienteLedger(tx, tenantId, clienteId);
  const perfil = await tx.cliente.findUniqueOrThrow({ where: { tenantId, clienteId }, select: {
    totalComprado: true, cantidadCompras: true, ultimaCompra: true,
  } });
  if (perfil.totalComprado == null || perfil.totalComprado < delta ||
      perfil.cantidadCompras == null || perfil.cantidadCompras < Number(quitarFrecuencia)) throw conflicto();
  await tx.venta.update({ where: { tenantId, ventaId }, data: {
    cdpImporteRevertido: acumulado, cdpFrecuenciaRevertida: venta.cdpFrecuenciaRevertida || quitarFrecuencia,
  } });
  let ultimaCompra = perfil.ultimaCompra;
  if (quitarFrecuencia && (!ultimaCompra || ultimaCompra <= costoVentaFecha)) {
    // Una fecha histórica más reciente no se descarta; el resto se reconstruye
    // solo desde compras efectivas con evidencia de contabilización.
    const ultima = await tx.venta.findFirst({ where: {
      tenantId, clienteId, cdpCompraProcesada: true, cdpFrecuenciaRevertida: false,
      estado: { in: ['ENTREGADA', 'FACTURADA'] }, deletedAt: null, costoVentaFecha: { not: null },
    }, orderBy: { costoVentaFecha: 'desc' }, select: { costoVentaFecha: true } });
    ultimaCompra = ultima?.costoVentaFecha ?? null;
  }
  await tx.cliente.update({ where: { tenantId, clienteId }, data: {
    totalComprado: perfil.totalComprado - delta,
    cantidadCompras: perfil.cantidadCompras - Number(quitarFrecuencia), ultimaCompra,
  } });
  return true;
}
