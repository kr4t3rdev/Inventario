import { Prisma } from '@/generated/prisma/client'
import { ServerActionError } from '@/lib/api/errors'

const D = Prisma.Decimal
function invalid(): never {
  throw new ServerActionError('repairTotals', 'PUT', 400, 'Importes de reparación no válidos')
}

function amount(value: unknown): Prisma.Decimal {
  if (typeof value !== 'number' && typeof value !== 'string' && !D.isDecimal(value)) invalid()
  try {
    const result = new D(value as string | number | Prisma.Decimal)
    if (result.isFinite() && !result.isNegative()) return result
  } catch { /* Domain error below. */ }
  return invalid()
}

/** Calculates extended material amount without trusting a client total. */
export function repairMaterialTotal(quantity: number, unitPrice: unknown): Prisma.Decimal {
  if (!Number.isSafeInteger(quantity) || quantity <= 0) invalid()
  return amount(unitPrice).mul(quantity)
}

/** Canonical customer amount for both repair mutation entry points. */
export function calculateRepairTotals(
  items: ReadonlyArray<{ precio: unknown }>,
  materials: ReadonlyArray<{ total: unknown }>,
  discount: unknown,
  warranty: boolean,
) {
  const subtotal = items.reduce((sum, item) => sum.plus(amount(item.precio)), new D(0))
    .plus(materials.reduce((sum, item) => sum.plus(amount(item.total)), new D(0)))
  const descuento = warranty ? subtotal : amount(discount)
  if (descuento.gt(subtotal)) invalid()
  return { subtotal, descuento, total: subtotal.minus(descuento) }
}
