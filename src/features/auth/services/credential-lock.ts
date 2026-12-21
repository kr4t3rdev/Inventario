import type { Prisma } from '@/generated/prisma/client';
import { prismaPlatform } from '@/lib/db/platform-prisma';

/**
 * @description Serializa el acceso por contraseña y su restablecimiento por usuario.
 * @param {string} userId - Identificador del usuario que controla el bloqueo.
 * @param {(tx: Prisma.TransactionClient) => Promise<T>} operation - Operación protegida.
 * @returns {Promise<T>} Resultado de la operación protegida.
 */
export async function withCredentialLock<T>(
  userId: string,
  operation: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  return prismaPlatform.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${userId}, 782314))::text`;
    return operation(tx);
  }, { timeout: 30000, maxWait: 10000 });
}
