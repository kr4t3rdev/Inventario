/** Saldo efectivo de un lote: el techo persistido no descuenta las asignaciones activas. */
export function saldoDisponibleLote(cantidadBase: number, cantidadAsignada: number): number {
    return Math.max(0, cantidadBase - cantidadAsignada);
}
