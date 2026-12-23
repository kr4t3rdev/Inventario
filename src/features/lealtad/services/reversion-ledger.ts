import type { Prisma } from '@/generated/prisma/client';
import { ActionError } from '@/lib/server-actions/types';
import { retenerEventoLealtad } from '@/features/automatizacion/services/outbox-lealtad';
import { crearIdempotenciaKey } from './idempotency-service';
import { lockClienteLedger } from './lealtad-ledger-service';
import { calcularDeltaReversion } from './reversion-calculo';
import { revertirCashbackBajoLock } from './cashback-reversion-ledger';

export type ReversionCompra = { tenantId: string; ventaId: string } & (
  { origen: 'DEVOLUCION'; devolucionId: string } | { origen: 'ANULACION' }
);
const conflicto = () => new ActionError('Evidencia de reversión inválida', 'LEDGER_CONFLICTO');

/** Solo desde la transacción de devolución registrada o anulación ya marcada. */
export async function revertirPuntosDeCompra(tx: Prisma.TransactionClient, input: ReversionCompra, autorizado = false): Promise<number> {
  const { tenantId, ventaId } = input;
  const [venta] = await tx.$queryRaw<Array<{ clienteId: string | null; total: number | null; estado: string; deletedAt: Date | null }>>`
    SELECT "clienteId", "total", "estado", "deletedAt" FROM "Venta"
    WHERE "ventaId" = ${ventaId} AND "tenantId" = ${tenantId} FOR UPDATE`;
  if (!venta) throw conflicto();
  let acumulado: number | null;
  if (input.origen === 'ANULACION') {
    if (venta.estado !== 'ANULADA' || !venta.deletedAt) throw conflicto();
    acumulado = venta.total;
  } else {
    if (venta.deletedAt || !['ENTREGADA', 'FACTURADA'].includes(venta.estado)) throw conflicto();
    const where = { tenantId, ventaId, estado: 'REGISTRADA' as const };
    const origen = await tx.devolucionVenta.findFirst({ where: { ...where, devolucionId: input.devolucionId }, select: { devolucionId: true } });
    if (!origen) throw conflicto();
    const suma = await tx.devolucionVenta.aggregate({ where, _sum: { total: true } });
    acumulado = suma._sum.total ?? 0;
  }
  const clienteId = venta.clienteId;
  if (!clienteId) return 0;
  await lockClienteLedger(tx, tenantId, clienteId);
  await revertirCashbackBajoLock(tx, { ...input, clienteId }, autorizado);
  const original = await tx.historialPuntos.findFirst({ where: { tenantId, idempotenciaKey: crearIdempotenciaKey('COMPRA', ventaId) } });
  if (!original) return 0;
  if (venta.total === null || venta.total < 0 || acumulado === null) throw conflicto();
  if (original.clienteId !== clienteId || original.tipo !== 'COMPRA' || original.referenciaId !== ventaId || original.puntos <= 0) throw conflicto();
  const tipo = 'REVERSO_COMPRA';
  const idempotenciaKey = crearIdempotenciaKey(tipo, JSON.stringify([original.historialId, input.origen, input.origen === 'DEVOLUCION' ? input.devolucionId : ventaId]));
  const previo = await tx.historialPuntos.findFirst({ where: { tenantId, idempotenciaKey } });
  if (previo) {
    if (previo.clienteId !== clienteId || previo.programaId !== original.programaId || previo.tipo !== tipo || previo.referenciaId !== ventaId || previo.puntos >= 0) throw conflicto();
    return 0;
  }
  const movimientos = await tx.historialPuntos.findMany({ where: { tenantId, clienteId, programaId: original.programaId, tipo, referenciaId: ventaId }, select: { puntos: true } });
  if (movimientos.some(m => m.puntos >= 0)) throw conflicto();
  const puntosYaRevertidos = movimientos.reduce((suma, m) => suma - m.puntos, 0);
  const delta = calcularDeltaReversion({ puntosOriginales: original.puntos, netoOriginal: venta.total, netoDevueltoAcumulado: acumulado, puntosYaRevertidos });
  if (!delta) return 0;
  const perfil = await tx.clienteLealtad.findFirst({ where: { tenantId, clienteId, programaId: original.programaId, programa: { tenantId } } });
  if (!perfil) throw conflicto();
  const saldoAcumulado = perfil.saldoPuntos - delta;
  if (!Number.isSafeInteger(saldoAcumulado) || saldoAcumulado < -2147483648) throw conflicto();
  const movimiento = await tx.historialPuntos.create({ data: {
    tenantId, clienteId, programaId: original.programaId, puntos: -delta, tipo, referenciaId: ventaId, saldoAcumulado, idempotenciaKey,
  } });
  await tx.clienteLealtad.update({ where: { tenantId, clienteId }, data: { saldoPuntos: saldoAcumulado } });
  if (autorizado && process.env.CRM_LOYALTY_OUTBOX_ENABLED === 'true') {
    await retenerEventoLealtad(tx, {
      tenantId, clienteId, tipo: 'puntos_revertidos', referenciaId: movimiento.historialId,
      datos: { puntos: movimiento.puntos }, ahora: movimiento.createdAt,
    });
  }
  return delta;
}
