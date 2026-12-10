import { prismaPlatform } from '@/lib/db/platform-prisma';

/**
 * @description Revoca todas las sesiones Better Auth de un usuario.
 * @param {string} userId - Identificador estable del usuario.
 * @returns {Promise<number>} Cantidad de sesiones eliminadas.
 */
export async function revokeBetterAuthSessions(userId: string): Promise<number> {
  const result = await prismaPlatform.session.deleteMany({ where: { userId } });
  return result.count;
}
