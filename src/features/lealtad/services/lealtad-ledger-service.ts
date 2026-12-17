import { Prisma } from '@/generated/prisma';
import { ActionError } from '@/lib/server-actions/types';
import { crearIdempotenciaKey } from './idempotency-service';

export type CompraLedger = { tenantId: string; clienteId: string; ventaId: string };
export type LedgerResultado = { puntos: number; motivo: string; totalCompra: number };

/** El cliente existe aun antes de crear su perfil: un lock serializa movimientos sin bloquear las FK de nuevas ventas. */
export async function lockClienteLedger(tx: Prisma.TransactionClient, tenantId: string, clienteId: string) {
  const clientes = await tx.$queryRaw<Array<{ clienteId: string }>>`
    SELECT "clienteId" FROM "Cliente" WHERE "clienteId" = ${clienteId} AND "tenantId" = ${tenantId} FOR NO KEY UPDATE`;
  if (clientes.length !== 1) throw new ActionError('Cliente no encontrado', 'NOT_FOUND');
}

/**
 * @description Solo la confirmación transaccional puede generar el crédito original.
 * @param {Prisma.TransactionClient} tx - Transacción activa.
 * @param {CompraLedger} data - Identidad de la compra.
 * @param {string} modo - Confirmación de compra o consulta posterior.
 * @returns Crédito histórico o resultado de la confirmación.
 */
export async function otorgarPuntosPorVenta(
  tx: Prisma.TransactionClient, data: CompraLedger, modo: 'confirmar' | 'consultar' = 'confirmar',
): Promise<LedgerResultado> {
  const { tenantId, clienteId, ventaId } = data;
  const [venta] = await tx.$queryRaw<Array<{ clienteId: string | null; total: number | null }>>`
    SELECT "clienteId", "total" FROM "Venta" WHERE "ventaId" = ${ventaId} AND "tenantId" = ${tenantId}
      AND "deletedAt" IS NULL AND "estado" IN ('ENTREGADA', 'FACTURADA') FOR UPDATE`;
  if (!venta || venta.clienteId !== clienteId || venta.total == null || venta.total < 0) {
    throw new ActionError('Venta no válida para puntos', 'VENTA_INVALIDA');
  }
  const totalCompra = venta.total;
  await lockClienteLedger(tx, tenantId, clienteId);
  const idempotenciaKey = crearIdempotenciaKey('COMPRA', ventaId);
  const previo = await tx.historialPuntos.findFirst({ where: { tenantId, idempotenciaKey } });
  if (previo) {
    if (previo.clienteId !== clienteId || previo.tipo !== 'COMPRA' || previo.referenciaId !== ventaId) {
      throw new ActionError('Referencia de puntos en conflicto', 'LEDGER_CONFLICTO');
    }
    return { puntos: previo.puntos, motivo: 'Ya procesado', totalCompra };
  }
  if (modo === 'consultar') {
    return { puntos: 0, motivo: 'Sin acreditación original', totalCompra };
  }
  // Bajo el lock de la venta, una devolución previa impide reconstruir el crédito
  // con el programa actual. Un replay con movimiento original ya retornó arriba.
  const devuelta = await tx.devolucionVenta.findFirst({
    where: { tenantId, ventaId, estado: 'REGISTRADA' }, select: { devolucionId: true },
  });
  if (devuelta) return { puntos: 0, motivo: 'Venta con devolución previa', totalCompra };
  const programa = await tx.programaLealtad.findFirst({ where: { tenantId, activo: true }, orderBy: { programaId: 'asc' } });
  if (!programa) return { puntos: 0, motivo: 'Sin programa activo', totalCompra };
  const puntos = new Prisma.Decimal(totalCompra).times(programa.puntosPorPeso).div(100)
    .toDecimalPlaces(0, Prisma.Decimal.ROUND_FLOOR).toNumber();
  if (!Number.isSafeInteger(puntos) || puntos < 0 || puntos > 2147483647) {
    throw new ActionError('Cantidad de puntos no válida', 'LEDGER_CONFLICTO');
  }
  if (puntos === 0) return { puntos: 0, motivo: 'Sin puntos a acumular', totalCompra };
  const perfil = await tx.clienteLealtad.findFirst({ where: { tenantId, clienteId } })
    ?? await tx.clienteLealtad.create({ data: { tenantId, clienteId, programaId: programa.programaId, saldoPuntos: 0 } });
  if (perfil.programaId !== programa.programaId) throw new ActionError('Programa de puntos en conflicto', 'LEDGER_CONFLICTO');
  const saldoAcumulado = perfil.saldoPuntos + puntos;
  if (saldoAcumulado > 2147483647) throw new ActionError('Saldo de puntos fuera de rango', 'LEDGER_CONFLICTO');
  await tx.historialPuntos.create({ data: {
    tenantId, clienteId, programaId: programa.programaId, puntos, tipo: 'COMPRA', referenciaId: ventaId,
    saldoAcumulado, idempotenciaKey,
  } });
  await tx.clienteLealtad.update({ where: { clienteId, tenantId }, data: { saldoPuntos: saldoAcumulado, puntosGanados: { increment: puntos } } });
  return { puntos, motivo: 'OK', totalCompra };
}
