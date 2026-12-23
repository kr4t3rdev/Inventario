import type { Prisma } from '@/generated/prisma/client';
import { getReembolsosTurnoCup } from '@/lib/services/reembolsos-turno';
import type { EsperadosArqueo } from '@/features/arqueo-caja/types';

export type ShiftExpected = EsperadosArqueo & {
  totalVentaTurno: number;
  reembolsosCup: number;
  evidenciaCompleta: boolean;
};

/** @description One tenant-scoped calculation for preview, persisted count and final closure. */
export async function getShiftExpected(
  db: Pick<Prisma.TransactionClient, 'venta' | 'devolucionVenta'>,
  turno: { id: string; tenantId: string; fondoInicialCup: number; fondoInicialUsd: number; estado?: string; fechaCierre?: Date | null },
): Promise<ShiftExpected> {
  const [ventas, reembolsosCup] = await Promise.all([
    db.venta.findMany({
      where: { turnoId: turno.id, tenantId: turno.tenantId, deletedAt: null, estado: { notIn: ['PEDIDO', 'ANULADA'] } },
      select: { estado: true, total: true, metodoPago: true, montoEfectivo: true, montoTarjeta: true,
        montoTransferencia: true, montoCredito: true,
        factura: { select: { cuentaPorCobrar: { select: { tenantId: true, estado: true, createdAt: true } } } } },
    }),
    getReembolsosTurnoCup(turno.id, turno.tenantId, db),
  ]);
  let ventasEfectivoCup = 0, esperadoTarjeta = 0, esperadoTransferencia = 0, esperadoCredito = 0;
  let evidenciaCompleta = true;
  for (const venta of ventas) {
    if (venta.estado === 'PEDIDO' || venta.estado === 'ANULADA') continue;
    const total = venta.total ?? 0;
    const amounts = [venta.montoEfectivo, venta.montoTarjeta, venta.montoTransferencia, venta.montoCredito];
    const allMissing = amounts.every(v => v == null);
    const noPayment = amounts.every(v => v == null || v === 0);
    const cxc = venta.factura?.cuentaPorCobrar;
    if (venta.metodoPago == null && venta.estado === 'ENTREGADA' && noPayment) continue; // pedido entregado, aún sin cobro
    // Una deuda vinculada y anterior al cierre certifica el origen del crédito,
    // aunque posteriormente se anule. Nunca atribuir una deuda creada después del cierre.
    const creditoHistorico = turno.estado === 'CERRADO' && turno.fechaCierre != null
      && cxc?.createdAt != null && cxc.createdAt <= turno.fechaCierre;
    const implicitCredit = (allMissing && venta.metodoPago === 'CREDITO') ||
      (noPayment && venta.metodoPago == null && venta.estado === 'FACTURADA' && cxc?.tenantId === turno.tenantId && (turno.estado === 'CERRADO' ? creditoHistorico : cxc.estado !== 'ANULADA'));
    const efectivo = venta.metodoPago === 'EFECTIVO' || venta.metodoPago === 'MIXTO' ? venta.montoEfectivo ?? 0 : 0;
    const tarjeta = venta.metodoPago === 'TARJETA' || venta.metodoPago === 'MIXTO' ? venta.montoTarjeta ?? 0 : 0;
    const transferencia = venta.metodoPago === 'TRANSFERENCIA' || venta.metodoPago === 'MIXTO' ? venta.montoTransferencia ?? 0 : 0;
    const credito = implicitCredit ? total : venta.metodoPago === 'CREDITO' || venta.metodoPago === 'MIXTO' ? venta.montoCredito ?? 0 : 0;
    if ([efectivo, tarjeta, transferencia, credito].some(n => !Number.isSafeInteger(n) || n < 0) ||
        efectivo + tarjeta + transferencia + credito !== total) evidenciaCompleta = false;
    ventasEfectivoCup += efectivo;
    esperadoTarjeta += tarjeta;
    esperadoTransferencia += transferencia;
    esperadoCredito += credito;
  }
  return {
    esperadoEfectivoCup: ventasEfectivoCup - reembolsosCup, esperadoEfectivoUsd: turno.fondoInicialUsd,
    esperadoTarjeta, esperadoTransferencia, esperadoCredito,
    fondoInicialCup: turno.fondoInicialCup, fondoInicialUsd: turno.fondoInicialUsd, ventasEfectivoCup, ventasEfectivoUsd: 0,
    totalVentaTurno: ventasEfectivoCup + esperadoTarjeta + esperadoTransferencia + esperadoCredito,
    reembolsosCup, evidenciaCompleta,
  };
}
