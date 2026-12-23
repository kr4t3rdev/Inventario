import type { Prisma } from '@/generated/prisma/client';

// Serialize writers of the same sale before acquiring any other domain lock.
// This avoids sale/accounting lock cycles without reversing inventory locks.
export async function lockSaleMutation(
  tx: Pick<Prisma.TransactionClient, '$executeRaw'>,
  tenantId: string,
  ventaId: string,
): Promise<void> {
  const identity = JSON.stringify(['venta-mutation', tenantId, ventaId]);
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${identity}, 0))`;
}
