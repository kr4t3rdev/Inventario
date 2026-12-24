import { Prisma } from '@/generated/prisma/client';

export const BookDecimal = Prisma.Decimal.clone({ precision: 50 });
export const bookDecimal = (value: Prisma.Decimal | string | number | null | undefined) => new BookDecimal(value ?? 0);
export const sumBookValues = (values: readonly string[]) => values.reduce((total, value) => total.add(value), bookDecimal(0)).toFixed();

export async function functionalBookCurrency(db: Prisma.TransactionClient, tenantId: string): Promise<string> {
 const policy = await db.tenantAccountingPolicy.findUnique({ where: { tenantId }, select: { functionalCurrencyCode: true } });
 const code = policy?.functionalCurrencyCode?.trim().toUpperCase();
 return code && /^[A-Z]{3}$/.test(code) ? code : 'XXX';
}
