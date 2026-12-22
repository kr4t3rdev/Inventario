import type { Prisma } from '@/generated/prisma/client';

/** Lock product identities in a stable order before reading FIFO or writing stock. */
export async function lockInventoryProducts(
  tx: Prisma.TransactionClient, tenantId: string, productIds: readonly string[],
): Promise<void> {
  for (const id of [...new Set(productIds)].sort()) {
    await tx.$queryRaw`SELECT "id" FROM "Producto" WHERE "tenantId" = ${tenantId} AND "id" = ${id} FOR NO KEY UPDATE`;
  }
}
