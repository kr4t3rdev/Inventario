type ShiftCount = { totalEfectivoCup: number; totalTarjeta: number; totalTransferencia: number; totalCredito: number };

/** @description Compara arqueo y ventas en centavos CUP; la tolerancia es un centavo. */
export function shiftBalance(ventasCentavos: number, fondoCentavos: number, arqueo: ShiftCount) {
  const contado = arqueo.totalEfectivoCup - fondoCentavos + arqueo.totalTarjeta + arqueo.totalTransferencia + arqueo.totalCredito;
  const diferencia = contado - ventasCentavos;
  return { contado, diferencia, coincide: Math.abs(diferencia) <= 1 };
}

import type { ShiftExpected } from './shift-expected';

/** @description Each payment medium must reconcile independently; USD is never mixed with CUP. */
export function compareShiftBalance(expected: ShiftExpected, arqueo: ShiftCount & { totalEfectivoUsd: number }) {
  const saldo = shiftBalance(expected.totalVentaTurno - expected.reembolsosCup, expected.fondoInicialCup, arqueo);
  const diferencias = {
    'Efectivo CUP': arqueo.totalEfectivoCup - expected.fondoInicialCup - expected.esperadoEfectivoCup,
    'Efectivo USD': arqueo.totalEfectivoUsd - expected.esperadoEfectivoUsd,
    Tarjeta: arqueo.totalTarjeta - expected.esperadoTarjeta,
    Transferencia: arqueo.totalTransferencia - expected.esperadoTransferencia,
    Crédito: arqueo.totalCredito - expected.esperadoCredito,
  };
  return { ...saldo, diferencias, coincide: expected.evidenciaCompleta && Object.values(diferencias).every(d => Math.abs(d) <= 1) && saldo.coincide };
}

export function describeShiftMismatch(saldo: ReturnType<typeof compareShiftBalance>) {
  const details = Object.entries(saldo.diferencias).filter(([, d]) => Math.abs(d) > 1)
    .map(([medio, d]) => `${medio}: ${(d / 100).toFixed(2)}`).join(', ');
  return details ? `Diferencias por medio: ${details}.` : 'La evidencia de los pagos del turno no permite certificar el cuadre.';
}
