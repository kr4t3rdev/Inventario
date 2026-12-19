import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parsePrismaSchemaModels } from '@/lib/db/prisma-schema-parser';
import type { PrismaSchemaModel } from '@/lib/db/prisma-schema-parser';

export const PRISMA_SCHEMA_MODELS = parsePrismaSchemaModels(
  readFileSync(resolve(process.cwd(), 'prisma/schema.prisma'), 'utf8'),
);

/**
 * @description Busca un modelo en el schema Prisma cargado para los tests de contrato.
 * @param {string} modelName - Nombre exacto del modelo.
 * @returns {PrismaSchemaModel | undefined} Modelo encontrado, si existe.
 */
export function getPrismaSchemaModel(modelName: string): PrismaSchemaModel | undefined {
  return PRISMA_SCHEMA_MODELS.find((model) => model.name === modelName);
}
