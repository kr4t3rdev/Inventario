export interface ExactMinorRational {
  numerator: string;
  denominator: string;
}

function decode(value: ExactMinorRational) {
  if (!/^(0|-?[1-9]\d*)$/.test(value.numerator) || !/^[1-9]\d*$/.test(value.denominator)) {
    throw new RangeError('Importe racional inválido');
  }
  return [BigInt(value.numerator), BigInt(value.denominator)] as const;
}
const absolute = (value: bigint) => value < BigInt(0) ? -value : value;
function gcd(first: bigint, second: bigint) {
  let a = absolute(first);
  let b = absolute(second);
  while (b !== BigInt(0)) [a, b] = [b, a % b];
  return a;
}

/** Call only over accrued, evidence-verified values of the same currency
 * and minor scale. No grouping/evidence inference in this arithmetic.
 */
export function sumExactMinorRationals(values: readonly ExactMinorRational[]): ExactMinorRational {
  let numerator = BigInt(0);
  let denominator = BigInt(1);
  for (const value of values) {
    const [n, d] = decode(value);
    const shared = gcd(denominator, d);
    const newDenominator = denominator / shared * d;
    numerator = numerator * (d / shared) + n * (denominator / shared);
    const reduce = gcd(numerator, newDenominator);
    numerator /= reduce;
    denominator = newDenominator / reduce;
  }
  return { numerator: String(numerator), denominator: String(denominator) };
}

function powerOfTen(scale: number) {
  if (!Number.isInteger(scale) || scale < 0 || scale > 18) throw new RangeError('Escala inválida');
  return BigInt('1' + '0'.repeat(scale));
}

/** HALF_UP only at final presentation; input must be the original exact
 * ratio, never an already rounded display. Returns a decimal string.
 */
export function presentExactMinorRational(value: ExactMinorRational, sourceScale: number, displayScale = sourceScale) {
  const [n, d] = decode(value);
  const magnitude = absolute(n) * powerOfTen(displayScale);
  const divisor = d * powerOfTen(sourceScale);
  let rounded = magnitude / divisor;
  if ((magnitude % divisor) * BigInt(2) >= divisor) rounded += BigInt(1);
  const sign = n < BigInt(0) && rounded !== BigInt(0) ? '-' : '';
  const digits = rounded.toString().padStart(displayScale + 1, '0');
  if (displayScale === 0) return sign + digits;
  return sign + digits.slice(0, -displayScale) + '.' + digits.slice(-displayScale);
}
