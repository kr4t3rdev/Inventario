import type { Cupon, CuponUso, CuponCashbackLinea, Prisma } from '@/generated/prisma/client';
import { ActionError } from '@/lib/server-actions/types';
import { cashbackSnapshotValido, coincideCashback, type CashbackReserva } from './cashback-reserva';

export type ReservaCupon = {
  tenantId: string;
  ventaId: string;
  cuponId: string;
  clienteId: string | null;
  descuentoAplicado: number;
  canal: string;
  cashback?: CashbackReserva;
};

export function leerSnapshot(uso: CuponUso & { cashbackLineas: CuponCashbackLinea[] }): CashbackReserva | null {
  if (!uso.cashbackProgramaId || !uso.cashbackMoneda || !uso.cashbackPorcentajeBps ||
    !uso.cashbackBaseCentavos || !uso.cashbackRecompensaCentavos || !uso.cashbackPuntos ||
    !uso.cashbackPuntosMinimos || !uso.cashbackValorCanjeCentavos) return null;
  return { programaId: uso.cashbackProgramaId, moneda: uso.cashbackMoneda,
    porcentajeBps: uso.cashbackPorcentajeBps, baseElegibleCentavos: uso.cashbackBaseCentavos,
    recompensaCentavos: uso.cashbackRecompensaCentavos, puntos: uso.cashbackPuntos,
    puntosMinimos: uso.cashbackPuntosMinimos, valorCanjeCentavos: uso.cashbackValorCanjeCentavos,
    lineas: uso.cashbackLineas };
}

function camposSnapshot(cashback: CashbackReserva) {
  return { cashbackProgramaId: cashback.programaId, cashbackMoneda: cashback.moneda,
    cashbackPorcentajeBps: cashback.porcentajeBps, cashbackBaseCentavos: cashback.baseElegibleCentavos,
    cashbackRecompensaCentavos: cashback.recompensaCentavos, cashbackPuntos: cashback.puntos,
    cashbackPuntosMinimos: cashback.puntosMinimos, cashbackValorCanjeCentavos: cashback.valorCanjeCentavos,
    cashbackLineas: { create: cashback.lineas } };
}

export async function registrarUsoCupon(
  tx: Prisma.TransactionClient,
  data: ReservaCupon,
  verificar: (cupon: Cupon, usosPorCliente: number) => boolean | Promise<boolean>,
): Promise<boolean> {
  const { cashback, ...uso } = data;
  const { tenantId, ventaId, cuponId, clienteId, descuentoAplicado, canal } = uso;
  if (!Number.isSafeInteger(descuentoAplicado) || (cashback ? descuentoAplicado !== 0 || !clienteId : descuentoAplicado <= 0)) {
    throw new ActionError('Cupón no válido', 'CUPON_INVALIDO');
  }

  // Serializar reintentos y cupones distintos sobre la misma venta.
  const ventas = await tx.$queryRaw<Array<{ clienteId: string | null }>>`
    SELECT "clienteId" FROM "Venta"
    WHERE "ventaId" = ${ventaId} AND "tenantId" = ${tenantId}
      AND "deletedAt" IS NULL AND "estado" NOT IN ('PEDIDO', 'ANULADA')
    FOR UPDATE
  `;
  if (ventas.length !== 1 || ventas[0].clienteId !== clienteId) {
    throw new ActionError('Cupón no válido', 'CUPON_INVALIDO');
  }
  const anterior = await tx.cuponUso.findFirst({ where: { tenantId, ventaId }, include: { cashbackLineas: true } });
  if (anterior) {
    if (anterior.cuponId === cuponId && anterior.clienteId === clienteId
      && anterior.descuentoAplicado === descuentoAplicado && anterior.canal === canal
      && coincideCashback(cashback ?? null, leerSnapshot(anterior))) return false;
    throw new ActionError('La venta ya tiene otro canje', 'CUPON_CONFLICTO');
  }

  // Todos los nuevos canjes del mismo cupón se serializan en esta fila.
  const cupones = await tx.$queryRaw<Array<{ cuponId: string }>>`
    SELECT "cuponId" FROM "Cupon"
    WHERE "cuponId" = ${cuponId} AND "tenantId" = ${tenantId}
    FOR UPDATE
  `;
  if (cupones.length !== 1) throw new ActionError('Cupón no válido', 'CUPON_INVALIDO');

  // Leer el estado después del lock para no decidir sobre una foto anterior.
  const cupon = await tx.cupon.findFirst({ where: { tenantId, cuponId } });
  const ahora = new Date();
  if (!cupon || !cupon.activo || (cupon.tipo === 'CASHBACK_PUNTOS') !== Boolean(cashback) || cupon.validoDesde > ahora
    || (cupon.validoHasta && cupon.validoHasta < ahora)) {
    throw new ActionError('Cupón no válido', 'CUPON_INVALIDO');
  }
  const usosTotales = cupon.vecesMaximo == null ? 0
    : await tx.cuponUso.count({ where: { tenantId, cuponId } });
  if (cupon.vecesMaximo != null && Math.max(cupon.vecesUsado, usosTotales) >= cupon.vecesMaximo) {
    throw new ActionError('Cupón no válido', 'CUPON_INVALIDO');
  }
  const usosPorCliente = clienteId && cupon.vecesPorCliente != null
    ? await tx.cuponUso.count({ where: { tenantId, cuponId, clienteId } }) : 0;
  if ((cupon.vecesPorCliente != null && (!clienteId || usosPorCliente >= cupon.vecesPorCliente))
    || !await verificar(cupon, usosPorCliente)) {
    throw new ActionError('Cupón no válido', 'CUPON_INVALIDO');
  }

  if (cashback) {
    // Mismo programa canónico que el ledger ordinario: impedir cambios de conversión durante el canje.
    const [programa] = await tx.$queryRaw<Array<{
      programaId: string; monedaCanje: string | null; puntosMinimos: number; valorCanje: number;
    }>>`
      SELECT "programaId", "monedaCanje", "puntosMinimos", "valorCanje" FROM "ProgramaLealtad"
      WHERE "tenantId" = ${tenantId} AND "activo" = true
      ORDER BY "programaId" ASC LIMIT 1 FOR SHARE
    `;
    if (!programa || programa.programaId !== cashback.programaId || programa.monedaCanje !== cashback.moneda ||
      programa.puntosMinimos !== cashback.puntosMinimos || programa.valorCanje !== cashback.valorCanjeCentavos) {
      throw new ActionError('Cupón no válido', 'CUPON_INVALIDO');
    }
    const items = await tx.ventaItem.findMany({
      where: { ventaId, venta: { tenantId }, id: { in: cashback.lineas.map(l => l.ventaItemId) } },
      select: { id: true, cantidad: true, total: true },
    });
    if (!cashbackSnapshotValido(cashback, items)) throw new ActionError('Cupón no válido', 'CUPON_INVALIDO');
  }
  await tx.cuponUso.create({ data: { ...uso, ...(cashback ? camposSnapshot(cashback) : {}) } });
  await tx.cupon.update({ where: { cuponId, tenantId }, data: { vecesUsado: { increment: 1 } } });
  return true;
}
