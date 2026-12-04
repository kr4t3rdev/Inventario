/**
 * @description Convierte el fin inclusivo de un período en un límite exclusivo.
 * @param {Date} fechaFin - Último instante que pertenece al período.
 * @returns {Date} Primer instante fuera del período.
 */
export function getExclusivePeriodCutoff(fechaFin: Date): Date {
  const timestamp = fechaFin.getTime();
  if (!Number.isFinite(timestamp) || timestamp >= 8_640_000_000_000_000) {
    throw new Error('El fin del período no es válido');
  }
  return new Date(timestamp + 1);
}
