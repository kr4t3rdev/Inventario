import type { Prisma } from '@/generated/prisma/client';
import { getTenantContext } from '@/lib/db/tenant-context';
import { crearIdempotenciaKey } from '@/features/lealtad/services/idempotency-service';
import { retenerEventoLealtad } from './outbox-lealtad';

export type CompraEvento = { tenantId: string; ventaId: string; clienteId: string | null };

/** @description Retiene los eventos de una compra confirmada sin entregarlos.
 * La captura requiere flag explícito y entitlement; el transporte no se habilita.
 */
export async function retenerEventosCompra(
  tx: Prisma.TransactionClient, compra: CompraEvento, autorizado: boolean,
): Promise<void> {
  const { tenantId, ventaId, clienteId } = compra;
  if (process.env.CRM_LOYALTY_OUTBOX_ENABLED !== 'true' || !autorizado || !clienteId) return;
  if (getTenantContext()?.tenantId !== tenantId || !tenantId) {
    throw new Error('Contexto de tenant inválido para la compra');
  }
  const venta = await tx.venta.findFirst({
    where: { tenantId, ventaId, clienteId, deletedAt: null,
      estado: { in: ['ENTREGADA', 'FACTURADA'] }, cliente: { tenantId } },
    select: { total: true, createdAt: true, costoVentaFecha: true },
  });
  if (!venta || venta.total === null || venta.total < 0) {
    throw new Error('Venta no válida para el evento de compra');
  }

  const base = { tenantId, clienteId };
  await retenerEventoLealtad(tx, {
    ...base, tipo: 'COMPRA_COMPLETADA', referenciaId: ventaId,
    datos: { totalCentavos: venta.total }, ahora: venta.costoVentaFecha ?? venta.createdAt,
  });
  const puntos = await tx.historialPuntos.findFirst({
    where: { tenantId, clienteId, referenciaId: ventaId, tipo: 'COMPRA',
      idempotenciaKey: crearIdempotenciaKey('COMPRA', ventaId), puntos: { gt: 0 } },
    select: { puntos: true, createdAt: true },
  });
  if (puntos) await retenerEventoLealtad(tx, {
    ...base, tipo: 'puntos_acumulados', referenciaId: ventaId,
    datos: { puntos: puntos.puntos }, ahora: puntos.createdAt,
  });
  const usos = await tx.cuponUso.findMany({
    where: { tenantId, ventaId, clienteId },
    select: { usoId: true, descuentoAplicado: true, createdAt: true, cashbackProgramaId: true,
      cashbackPuntos: true, cashbackMoneda: true, cashbackRecompensaCentavos: true },
    orderBy: { usoId: 'asc' },
  });
  for (const uso of usos) {
    if (uso.cashbackProgramaId) {
      if (!uso.cashbackPuntos || !uso.cashbackMoneda || !uso.cashbackRecompensaCentavos || uso.descuentoAplicado !== 0) {
        throw new Error('Cashback sin evidencia');
      }
      const movimiento = await tx.historialPuntos.findFirst({
        where: { tenantId, clienteId, programaId: uso.cashbackProgramaId, tipo: 'CASHBACK',
          referenciaId: uso.usoId, idempotenciaKey: crearIdempotenciaKey('CASHBACK', uso.usoId), puntos: uso.cashbackPuntos },
        select: { historialId: true, puntos: true, createdAt: true },
      });
      if (!movimiento) throw new Error('Cashback no acreditado');
      await retenerEventoLealtad(tx, {
        ...base, tipo: 'cashback_acumulado', referenciaId: movimiento.historialId,
        datos: { puntos: movimiento.puntos, recompensaCentavos: uso.cashbackRecompensaCentavos, moneda: uso.cashbackMoneda },
        ahora: movimiento.createdAt,
      });
      continue;
    }
    if (uso.descuentoAplicado <= 0) continue;
    await retenerEventoLealtad(tx, {
      ...base, tipo: 'cupon_redimido', referenciaId: uso.usoId,
      datos: { descuentoCentavos: uso.descuentoAplicado }, ahora: uso.createdAt,
    });
  }
}
