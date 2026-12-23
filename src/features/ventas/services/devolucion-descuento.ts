/** Función pura compartida por el writer fiscal y su vista previa. Centavos enteros. */
export function calcularDescuentoAcumulado(
  bruto: number, brutoPrevio: number, subtotal: number, descuentoVenta: number, descuentoYaDevuelto: number,
): number {
  const descuentoOriginal = Math.max(0, Math.min(descuentoVenta, bruto));
  const brutoAcumulado = Math.min(bruto, brutoPrevio + subtotal);
  const objetivo = bruto > 0
    ? Number(BigInt(descuentoOriginal) * BigInt(brutoAcumulado) / BigInt(bruto))
    : 0;
  // Nunca devolver un total negativo ni alterar los documentos ya registrados.
  const descuentoRestante = Math.max(0, descuentoOriginal - descuentoYaDevuelto);
  return Math.min(subtotal, descuentoRestante, Math.max(0, objetivo - descuentoYaDevuelto));
}
