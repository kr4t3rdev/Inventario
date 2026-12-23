type ShiftCount = { totalEfectivoCup: number; totalTarjeta: number; totalTransferencia: number; totalCredito: number };

/** @description Compara arqueo y ventas en centavos CUP; la tolerancia es un centavo. */
export function shiftBalance(ventasCentavos: number, fondoCentavos: number, arqueo: ShiftCount) {
  const contado = arqueo.totalEfectivoCup - fondoCentavos + arqueo.totalTarjeta + arqueo.totalTransferencia + arqueo.totalCredito;
  const diferencia = contado - ventasCentavos;
  return { contado, diferencia, coincide: Math.abs(diferencia) <= 1 };
}
