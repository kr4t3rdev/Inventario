import { Prisma } from '@/generated/prisma/client';

const Decimal = Prisma.Decimal.clone({ precision: 80 });
const BANK_AMOUNT = /^-?\d{1,30}(?:\.\d{1,4})?$/;

interface BankBalanceBoundary {
  at: Date;
  amount: string;
}

interface BankCutoffEvidence {
  currency: string;
  opening: BankBalanceBoundary;
  cutoff: Date;
  control: BankBalanceBoundary;
  movements: readonly { id: string; at: Date; delta: string; currency: string }[];
}

/** @description Lee un importe exacto en la moneda de la cuenta. */
function parseAmount(value: string): Prisma.Decimal {
  if (!BANK_AMOUNT.test(value)) throw new Error('Importe bancario inválido');
  return new Decimal(value);
}

/**
 * @description Deriva el saldo de una cuenta desde movimientos verificados.
 * @param evidence - Saldos y movimientos de una cuenta, en su moneda original.
 * El saldo de cada límite excluye los movimientos que ocurren en ese instante.
 * El consumidor debe acreditar la cobertura íntegra de los movimientos.
 * @returns Importe exacto, conciliado contra el saldo de control.
 */
export function deriveBankBalanceAtCutoff(evidence: BankCutoffEvidence): string {
  const { currency, opening, cutoff, control, movements } = evidence;
  const start = opening.at.getTime();
  const end = control.at.getTime();
  const boundary = cutoff.getTime();
  if (![start, end, boundary].every(Number.isFinite) || start > boundary || boundary > end) {
    throw new Error('El corte bancario está fuera del intervalo de evidencia');
  }

  const ids = new Set<string>();
  const initial = parseAmount(opening.amount);
  let atCutoff = initial;
  let atControl = initial;
  for (const movement of movements) {
    const time = movement.at.getTime();
    if (
      !Number.isFinite(time) || time < start || time >= end ||
      movement.currency !== currency || !movement.id.trim() || ids.has(movement.id)
    ) {
      throw new Error('Movimiento bancario fuera de alcance, duplicado o en otra moneda');
    }
    ids.add(movement.id);
    const delta = parseAmount(movement.delta);
    atControl = atControl.plus(delta);
    if (time < boundary) atCutoff = atCutoff.plus(delta);
  }

  if (!atControl.eq(parseAmount(control.amount))) {
    throw new Error('Los movimientos no coinciden con el saldo de control');
  }
  return atCutoff.toString();
}
