/**
 * @description Resuelve una URL explícita de cliente o la URL por defecto del entorno.
 * @param {string | undefined} connectionString - URL específica para un cliente aislado.
 * @param {Readonly<Record<string, string | undefined>>} environment - Variables de entorno.
 * @returns {string} URL para el adaptador PostgreSQL.
 */
export function resolvePrismaConnectionString(
  connectionString?: string,
  environment: Readonly<Record<string, string | undefined>> = process.env,
): string {
  const resolvedConnectionString = connectionString || environment.DATABASE_URL;
  if (!resolvedConnectionString) {
    throw new Error('DATABASE_URL no está configurada para Prisma.');
  }

  return resolvedConnectionString;
}
