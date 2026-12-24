import { Prisma } from '@/generated/prisma/browser';

type Decimal = InstanceType<typeof Prisma.Decimal>;
type DecimalInput = string | number | Decimal;
const MAX_COMMISSION_RATE = new Prisma.Decimal('0.10');
const MAX_PAYOUT_USD = new Prisma.Decimal('9999999999.99');
const MAX_EXCHANGE_RATE = new Prisma.Decimal('99999999.9999');
const MAX_PAYOUT_CUP = new Prisma.Decimal('999999999999.99');

interface RecurringCommissionInput {
  /** Explicit commission base for new callers; this is the license list price. */
  commissionBaseUsd?: DecimalInput;
  /** @deprecated Use commissionBaseUsd. Kept for existing direct callers. */
  amountPaidUsd?: DecimalInput;
  commissionRate: DecimalInput;
}

interface RecurringCommissionSnapshot {
  commissionBaseUsd: Decimal;
  commissionRate: Decimal;
  commissionAmountUsd: Decimal;
}

interface SalesAgentPayoutInput {
  amountUsd: DecimalInput;
  availableBalanceUsd: DecimalInput;
  exchangeRateCupPerUsd: DecimalInput;
}

interface SalesAgentPayoutSnapshot {
  amountUsd: Decimal;
  exchangeRateCupPerUsd: Decimal;
  amountCup: Decimal;
  remainingBalanceUsd: Decimal;
}

/**
 * @description Calculates recurring commission from the standard license list price.
 * @param {RecurringCommissionInput} input - Standard list-price base and applicable dynamic rate.
 * @returns {RecurringCommissionSnapshot} Immutable USD commission snapshot.
 */
export function calculateRecurringCommission(
  input: RecurringCommissionInput,
): RecurringCommissionSnapshot {
  const commissionBaseInput = input.commissionBaseUsd ?? input.amountPaidUsd;
  if (commissionBaseInput === undefined) {
    throw new RangeError('Commission base in USD is required');
  }
  const commissionBaseUsd = new Prisma.Decimal(commissionBaseInput);
  const commissionRate = new Prisma.Decimal(input.commissionRate);

  assertPositive(commissionBaseUsd, 'Commission base in USD must be greater than zero');
  assertPositive(commissionRate, 'Commission rate must be greater than zero');

  if (commissionRate.gt(MAX_COMMISSION_RATE)) {
    throw new RangeError('Commission rate cannot exceed 10%');
  }

  const commissionAmountUsd = commissionBaseUsd.mul(commissionRate).toDecimalPlaces(2);
  assertPositive(
    commissionAmountUsd,
    'Commission amount must be greater than zero after rounding',
  );

  return {
    commissionBaseUsd,
    commissionRate,
    commissionAmountUsd,
  };
}

/**
 * @description Validates and calculates a partial CUP payout from an available USD balance.
 * @param {SalesAgentPayoutInput} input - Requested USD, available USD, and CUP/USD rate.
 * @returns {SalesAgentPayoutSnapshot} Currency conversion and remaining-balance snapshot.
 */
export function calculateSalesAgentPayout(
  input: SalesAgentPayoutInput,
): SalesAgentPayoutSnapshot {
  const amountUsd = new Prisma.Decimal(input.amountUsd).toDecimalPlaces(2);
  const availableBalanceUsd = new Prisma.Decimal(input.availableBalanceUsd);
  const exchangeRateCupPerUsd = new Prisma.Decimal(input.exchangeRateCupPerUsd).toDecimalPlaces(4);

  assertPositive(amountUsd, 'Payout amount in USD must be greater than zero');
  assertPositive(exchangeRateCupPerUsd, 'Exchange rate must be greater than zero');
  assertMaximum(amountUsd, MAX_PAYOUT_USD, 'Payout amount exceeds persisted decimal bounds');
  assertMaximum(
    exchangeRateCupPerUsd,
    MAX_EXCHANGE_RATE,
    'Exchange rate exceeds persisted decimal bounds',
  );

  if (amountUsd.gt(availableBalanceUsd)) {
    throw new RangeError('Payout amount cannot exceed the available balance');
  }

  const amountCup = calculatePayoutCup(amountUsd, exchangeRateCupPerUsd);
  assertPositive(amountCup, 'CUP payout must be greater than zero after rounding');
  assertMaximum(amountCup, MAX_PAYOUT_CUP, 'CUP payout exceeds persisted decimal bounds');

  return {
    amountUsd,
    exchangeRateCupPerUsd,
    amountCup,
    remainingBalanceUsd: availableBalanceUsd.sub(amountUsd).toDecimalPlaces(2),
  };
}

/** Shared client/server conversion using persisted USD and rate precision. */
export function calculatePayoutCup(amountUsd: DecimalInput, rate: DecimalInput): Decimal {
  return new Prisma.Decimal(amountUsd).toDecimalPlaces(2)
    .mul(new Prisma.Decimal(rate).toDecimalPlaces(4)).toDecimalPlaces(2);
}

/**
 * @description Ensures a monetary or rate value is strictly positive.
 * @param {Decimal} value - Prisma.Decimal value to validate.
 * @param {string} message - Domain error message.
 * @returns {void}
 */
function assertPositive(value: Decimal, message: string): void {
  if (!value.gt(0)) {
    throw new RangeError(message);
  }
}

/**
 * @description Ensures a Prisma.Decimal value fits its persisted upper bound.
 * @param {Decimal} value - Prisma.Decimal value to validate.
 * @param {Decimal} maximum - Inclusive database-compatible maximum.
 * @param {string} message - Domain error message.
 * @returns {void}
 */
function assertMaximum(value: Decimal, maximum: Decimal, message: string): void {
  if (!value.isFinite() || value.gt(maximum)) {
    throw new RangeError(message);
  }
}
