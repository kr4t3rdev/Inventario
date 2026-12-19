import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@/generated/prisma/client';
import { resolvePrismaConnectionString } from './prisma-client-config';

export interface CreatePrismaClientOptions {
  connectionString?: string;
}

/**
 * @description Crea un cliente Prisma 7 con el adaptador PostgreSQL requerido.
 * @param {CreatePrismaClientOptions} options - Configuración opcional del cliente.
 * @returns {PrismaClient} Cliente listo para conectarse cuando se ejecute una consulta.
 */
export function createPrismaClient(
  options: CreatePrismaClientOptions = {},
): PrismaClient {
  const connectionString = resolvePrismaConnectionString(options.connectionString);
  const adapter = new PrismaPg({ connectionString, options: '-c timezone=UTC' });

  return new PrismaClient({ adapter });
}
