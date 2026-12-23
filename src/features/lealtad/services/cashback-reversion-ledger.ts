import type { Prisma } from '@/generated/prisma/client';
import { ActionError } from '@/lib/server-actions/types';
import { retenerEventoLealtad } from '@/features/automatizacion/services/outbox-lealtad';
import { leerSnapshot } from '@/features/cupones/services/cupon-reserva';
import { cashbackSnapshotValido } from '@/features/cupones/services/cashback-reserva';
import { crearIdempotenciaKey } from './idempotency-service';
import { calcularDeltaReversion } from './reversion-calculo';
import { baseCashbackDevuelta } from './cashback-reversion-calculo';
import type { ReversionCompra } from './reversion-ledger';

const conflicto = () => new ActionError('Evidencia de reversión inválida', 'LEDGER_CONFLICTO');

/** Invocar después de validar devolución/anulación y bloquear Venta→Cliente en la misma transacción. */
export async function revertirCashbackBajoLock(tx: Prisma.TransactionClient, input: ReversionCompra & { clienteId: string }, autorizado = false): Promise<number> {
  const { tenantId, ventaId, clienteId } = input;
  const uso = await tx.cuponUso.findFirst({
    where: { tenantId, ventaId, clienteId, cashbackProgramaId: { not: null } },
    include: { cashbackLineas: true },
  });
  if (!uso) return 0;
  const original = await tx.historialPuntos.findFirst({ where: { tenantId, idempotenciaKey: crearIdempotenciaKey('CASHBACK', uso.usoId) } });
  if (!original) return 0;
  const snapshot = leerSnapshot(uso);
  if (!snapshot || uso.descuentoAplicado !== 0 || original.clienteId !== clienteId ||
    original.programaId !== snapshot.programaId || original.tipo !== 'CASHBACK' ||
    original.referenciaId !== uso.usoId || original.puntos !== snapshot.puntos) throw conflicto();
  const items = await tx.ventaItem.findMany({
    where: { ventaId, venta: { tenantId }, id: { in: snapshot.lineas.map(l => l.ventaItemId) } },
    select: { id: true, cantidad: true, total: true },
  });
  if (!cashbackSnapshotValido(snapshot, items)) throw conflicto();
  const tipo = 'REVERSO_CASHBACK';
  const idempotenciaKey = crearIdempotenciaKey(tipo, JSON.stringify([original.historialId, input.origen,
    input.origen === 'DEVOLUCION' ? input.devolucionId : ventaId]));
  const previo = await tx.historialPuntos.findFirst({ where: { tenantId, idempotenciaKey } });
  if (previo) {
    if (previo.clienteId !== clienteId || previo.programaId !== original.programaId || previo.tipo !== tipo ||
      previo.referenciaId !== uso.usoId || previo.puntos >= 0) throw conflicto();
    return 0;
  }
  const devuelto = input.origen === 'ANULACION' ? snapshot.baseElegibleCentavos : baseCashbackDevuelta(snapshot.lineas,
    await tx.devolucionVentaItem.findMany({
      where: { devolucion: { tenantId, ventaId, estado: 'REGISTRADA' },
        ventaItem: { ventaId, venta: { tenantId } }, ventaItemId: { in: snapshot.lineas.map(l => l.ventaItemId) } },
      select: { ventaItemId: true, cantidad: true },
    }));
  const programaId = original.programaId;
  const movimientos = await tx.historialPuntos.findMany({
    where: { tenantId, clienteId, programaId, tipo, referenciaId: uso.usoId }, select: { puntos: true },
  });
  if (movimientos.some(m => m.puntos >= 0)) throw conflicto();
  const delta = calcularDeltaReversion({ puntosOriginales: original.puntos, netoOriginal: snapshot.baseElegibleCentavos,
    netoDevueltoAcumulado: devuelto, puntosYaRevertidos: movimientos.reduce((suma, m) => suma - m.puntos, 0) });
  if (!delta) return 0;
  const perfil = await tx.clienteLealtad.findFirst({ where: { tenantId, clienteId, programaId, programa: { tenantId } } });
  if (!perfil) throw conflicto();
  const saldoAcumulado = perfil.saldoPuntos - delta;
  if (!Number.isSafeInteger(saldoAcumulado) || saldoAcumulado < -2147483648) throw conflicto();
  const movimiento = await tx.historialPuntos.create({ data: {
    tenantId, clienteId, programaId, puntos: -delta, tipo, referenciaId: uso.usoId, saldoAcumulado, idempotenciaKey,
  } });
  await tx.clienteLealtad.update({ where: { tenantId, clienteId }, data: { saldoPuntos: saldoAcumulado } });
  if (autorizado && process.env.CRM_LOYALTY_OUTBOX_ENABLED === 'true') {
    await retenerEventoLealtad(tx, {
      tenantId, clienteId, tipo: 'cashback_revertido', referenciaId: movimiento.historialId,
      datos: { puntos: movimiento.puntos, moneda: snapshot.moneda }, ahora: movimiento.createdAt,
    });
  }
  return delta;
}
