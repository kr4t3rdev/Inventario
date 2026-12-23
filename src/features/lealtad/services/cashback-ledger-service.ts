import type { Prisma } from '@/generated/prisma/client';
import { ActionError } from '@/lib/server-actions/types';
import { cashbackSnapshotValido } from '@/features/cupones/services/cashback-reserva';
import { leerSnapshot } from '@/features/cupones/services/cupon-reserva';
import { crearIdempotenciaKey } from './idempotency-service';
import { lockClienteLedger, type CompraLedger } from './lealtad-ledger-service';

/** Solo consumo de un snapshot reservado en la transacción de la venta, nunca del importe remitido por el cliente. */
export async function otorgarCashbackPorUso(tx: Prisma.TransactionClient, data: CompraLedger): Promise<{ puntos: number; historialId: string }> {
  const { tenantId, clienteId, ventaId } = data;
  const [venta] = await tx.$queryRaw<Array<{ clienteId: string | null }>>`
    SELECT "clienteId" FROM "Venta" WHERE "ventaId" = ${ventaId} AND "tenantId" = ${tenantId}
      AND "deletedAt" IS NULL AND "estado" IN ('ENTREGADA', 'FACTURADA') FOR UPDATE`;
  if (!venta || venta.clienteId !== clienteId) throw new ActionError('Venta no válida para puntos', 'VENTA_INVALIDA');
  await lockClienteLedger(tx, tenantId, clienteId);
  const uso = await tx.cuponUso.findFirst({ where: { tenantId, clienteId, ventaId }, include: { cashbackLineas: true } });
  const snapshot = uso && leerSnapshot(uso);
  if (!uso || uso.descuentoAplicado !== 0 || !snapshot) throw new ActionError('Cashback sin evidencia', 'LEDGER_CONFLICTO');
  const items = await tx.ventaItem.findMany({
    where: { ventaId, venta: { tenantId }, id: { in: snapshot.lineas.map(l => l.ventaItemId) } },
    select: { id: true, cantidad: true, total: true },
  });
  if (!cashbackSnapshotValido(snapshot, items)) throw new ActionError('Cashback sin evidencia', 'LEDGER_CONFLICTO');
  const { programaId, puntos } = snapshot;
  const idempotenciaKey = crearIdempotenciaKey('CASHBACK', uso.usoId);
  const previo = await tx.historialPuntos.findFirst({ where: { tenantId, idempotenciaKey } });
  if (previo) {
    if (previo.clienteId !== clienteId || previo.programaId !== programaId || previo.tipo !== 'CASHBACK' ||
      previo.referenciaId !== uso.usoId || previo.puntos !== puntos) throw new ActionError('Cashback en conflicto', 'LEDGER_CONFLICTO');
    return { puntos, historialId: previo.historialId };
  }
  const perfil = await tx.clienteLealtad.findFirst({ where: { tenantId, clienteId } })
    ?? await tx.clienteLealtad.create({ data: { tenantId, clienteId, programaId, saldoPuntos: 0 } });
  const saldoAcumulado = perfil.saldoPuntos + puntos;
  if (perfil.programaId !== programaId || !Number.isSafeInteger(saldoAcumulado) || saldoAcumulado > 2147483647 ||
    !Number.isSafeInteger(perfil.puntosGanados + puntos) || perfil.puntosGanados + puntos > 2147483647) {
    throw new ActionError('Cashback en conflicto', 'LEDGER_CONFLICTO');
  }
  const movimiento = await tx.historialPuntos.create({ data: {
    tenantId, clienteId, programaId, puntos, tipo: 'CASHBACK', referenciaId: uso.usoId, saldoAcumulado, idempotenciaKey,
  } });
  await tx.clienteLealtad.update({ where: { tenantId, clienteId }, data: { saldoPuntos: saldoAcumulado, puntosGanados: { increment: puntos } } });
  return { puntos, historialId: movimiento.historialId };
}
