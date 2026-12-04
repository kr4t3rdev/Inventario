import { z } from 'zod';

const bankEffectsSchema = z.array(z.object({
  cuentaId: z.string().min(1),
  moneda: z.string().min(1),
  delta: z.string().regex(/^-?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i).max(80),
})).min(1).max(2);

/**
 * @description Valida un abono de venta y su eventual débito de origen.
 * @param value - Efectos persistidos en la conciliación.
 * @param destinationId - Cuenta que recibió el cobro.
 * @returns Efectos válidos o null cuando no se puede acreditar la operación.
 */
export function parseBankSaleEffects(value: unknown, destinationId: string) {
  const parsed = bankEffectsSchema.safeParse(value);
  if (!parsed.success) return null;
  const [credit, debit] = parsed.data;
  const creditAmount = Number(credit.delta);
  const debitAmount = debit ? Number(debit.delta) : 0;
  if (credit.cuentaId !== destinationId || !Number.isFinite(creditAmount) || creditAmount <= 0 ||
    (debit && (debit.cuentaId === credit.cuentaId || !Number.isFinite(debitAmount) ||
      debitAmount >= 0))) {
    return null;
  }
  return parsed.data;
}
